use super::*;
use exomind_core::{AuthorKind, DeviceId};

#[derive(serde::Deserialize)]
struct Step {
    action: String,
    body: String,
    writer: String,
}

fn assert_history(
    replica: &Replica,
    profile: ProfileId,
    steps: &[Step],
    ids: &[EventId],
    writers: &[(DeviceId, Uuid)],
) {
    let reader = replica
        .host
        .native_human_session(&replica.owner, profile)
        .unwrap();
    let page = replica
        .host
        .events_page_with_tag(
            &reader,
            profile,
            &EventQuery::default(),
            Some("外心交接.v1"),
        )
        .unwrap();
    assert_eq!(page.items.len(), ids.len());
    for (index, event) in ids.iter().enumerate() {
        let record = page
            .items
            .iter()
            .find(|row| row.event_id == *event)
            .unwrap();
        assert_eq!(record.author_kind, AuthorKind::Human);
        assert_eq!((record.device_id, record.author_id), writers[index]);
        assert_eq!(record.text, steps[index].body);
        assert!(
            record
                .tags
                .contains(&format!("action.{}", steps[index].action))
        );
        if index > 0 {
            assert!(record.tags.contains(&format!("root.{}", ids[0])));
            assert!(record.tags.contains(&format!("prior.{}", ids[index - 1])));
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handoff_round_trip_preserves_writers_across_non_overlapping_connections() {
    let mut relay = Replica::new("192.0.2.151:43344");
    let mut issuer = Replica::new("192.0.2.152:43344");
    let mut recipient = Replica::new("192.0.2.153:43344");
    let profile = ProfileId::new();
    relay
        .host
        .provision_profile(&relay.owner, profile, "Independent workspace")
        .unwrap();
    join(&issuer, &relay, &relay.invite(profile)).await;
    join(&recipient, &relay, &relay.invite(profile)).await;
    let steps: Vec<Step> = serde_json::from_str(include_str!(
        "../../../../tests/fixtures/beta/handoff-v1.json"
    ))
    .unwrap();
    let mut ids: Vec<EventId> = Vec::new();
    let mut writers = Vec::new();
    for step in &steps {
        let source = if step.writer == "issuer" {
            &issuer
        } else {
            &recipient
        };
        let session = source
            .host
            .native_human_session(&source.owner, profile)
            .unwrap();
        let writer = source.host.profile_writer(&session, profile).unwrap();
        let mut tags = vec!["外心交接.v1".into(), format!("action.{}", step.action)];
        if let Some(prior) = ids.last() {
            tags.push(format!("root.{}", ids[0]));
            tags.push(format!("prior.{prior}"));
        } else {
            tags.push(format!("device.{}", recipient.host.device_id));
        }
        let command = CaptureCommand {
            command_id: CommandId::new(),
            event_id: EventId::new(),
            profile_id: profile,
            occurred_at_ms: 1_800_000_000_000,
            text: step.body.clone(),
            tags,
            originals: vec![],
        };
        assert!(matches!(source.host.capture(&session, &command), Err(HostError::Forbidden)));
        let (receipt, replay) = {
            let state = source.host.active_state().unwrap();
            let core = &crate::resources(&state).unwrap().core;
            let writer = core.local_human(profile).unwrap();
            (core.submit(&writer, &command).unwrap(), core.submit(&writer, &command).unwrap())
        };
        assert!(replay.replayed);
        assert_eq!(receipt.event_id, replay.event_id);
        ids.push(receipt.event_id);
        writers.push((writer.device_id, writer.author_id));
        if step.action == "offer" || step.action == "return" || step.action == "accept" {
            sync(source, &relay, profile).await;
            relay.restart_at("192.0.2.151:43344").await;
            assert_history(&relay, profile, &steps, &ids, &writers);
            let destination = if step.writer == "issuer" {
                &recipient
            } else {
                &issuer
            };
            sync(destination, &relay, profile).await;
            assert_history(destination, profile, &steps, &ids, &writers);
        }
    }
    assert_ne!(writers[0], writers[1]);
    issuer.restart_at("192.0.2.152:43344").await;
    recipient.restart_at("192.0.2.153:43344").await;
    for replica in [&issuer, &recipient, &relay] {
        assert_history(replica, profile, &steps, &ids, &writers);
        replica.stop().await;
    }
}

#[derive(serde::Serialize)]
struct Approval {
    profile: ProfileId,
    principal: Uuid,
    epoch: u64,
    invitation: Uuid,
    applicant: DeviceId,
    fingerprint: String,
}

fn approved(
    proposal: &Approval,
    applicant: &DeviceIdentityInfo,
    acceptance: &[u8],
    trusted: &[&DeviceIdentityInfo],
    signatures: &[(DeviceId, Vec<u8>)],
) -> bool {
    let payload = serde_json::to_vec(&("exomind/identity-trial/admit/1", proposal)).unwrap();
    let consent = serde_json::to_vec(&("exomind/identity-trial/accept/1", proposal)).unwrap();
    if applicant.device_id != proposal.applicant
        || applicant.fingerprint_sha256 != proposal.fingerprint
        || identity::verify_message(applicant, &consent, acceptance).is_err()
    {
        return false;
    }
    let mut devices = HashSet::new();
    let mut keys = HashSet::new();
    for (device, signature) in signatures {
        let Some(signer) = trusted.iter().find(|info| info.device_id == *device) else {
            return false;
        };
        if *device == proposal.applicant
            || signer.fingerprint_sha256 == proposal.fingerprint
            || !devices.insert(*device)
            || !keys.insert(&signer.fingerprint_sha256)
            || identity::verify_message(signer, &payload, signature).is_err()
        {
            return false;
        }
    }
    devices.len() >= 2
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn independent_device_approval_trial_binds_applicant_scope_and_policy_epoch() {
    let replicas =
        [161, 162, 163, 164].map(|number| Replica::new(&format!("192.0.2.{number}:43344")));
    let keys = replicas
        .each_ref()
        .map(|replica| replica.host.transport_identity(&replica.owner).unwrap());
    let trusted = [&keys[0].info, &keys[1].info, &keys[2].info];
    let applicant = &keys[3].info;
    let mut proposal = Approval {
        profile: ProfileId::new(),
        principal: Uuid::new_v4(),
        epoch: 1,
        invitation: Uuid::new_v4(),
        applicant: applicant.device_id,
        fingerprint: applicant.fingerprint_sha256.clone(),
    };
    let payload = serde_json::to_vec(&("exomind/identity-trial/admit/1", &proposal)).unwrap();
    let consent = serde_json::to_vec(&("exomind/identity-trial/accept/1", &proposal)).unwrap();
    let acceptance = keys[3].sign_message(&consent).unwrap();
    let signatures = [0, 2].map(|index| {
        (
            keys[index].info.device_id,
            keys[index].sign_message(&payload).unwrap(),
        )
    });
    let check =
        |request: &Approval, roster: &[&DeviceIdentityInfo], proofs: &[(DeviceId, Vec<u8>)]| {
            approved(request, applicant, &acceptance, roster, proofs)
        };
    assert!(check(&proposal, &trusted, &signatures));
    assert!(!check(&proposal, &trusted, &signatures[..1]));
    assert!(!check(
        &proposal,
        &trusted,
        &[signatures[0].clone(), signatures[0].clone()]
    ));
    assert!(!check(&proposal, &trusted[..2], &signatures));
    assert!(!approved(&proposal, applicant, &[], &trusted, &signatures));
    assert!(!approved(
        &proposal,
        &keys[1].info,
        &acceptance,
        &trusted,
        &signatures
    ));
    let invitation = proposal.invitation;
    proposal.invitation = Uuid::new_v4();
    assert!(!check(&proposal, &trusted, &signatures));
    proposal.invitation = invitation;
    proposal.epoch += 1;
    assert!(!check(&proposal, &trusted, &signatures));
    proposal.epoch = 1;
    proposal.profile = ProfileId::new();
    assert!(!check(&proposal, &trusted, &signatures));
    drop(keys);
    for replica in replicas {
        replica.stop().await;
    }
}
