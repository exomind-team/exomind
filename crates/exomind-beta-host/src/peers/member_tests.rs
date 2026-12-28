use super::*;
use crate::members::{Member, MemberAction, MemberResult};
use crate::{GrantKind, GrantRequest, Session};
use exomind_core::{AgentId, AuthorKind};

fn human(replica: &Replica, profile: ProfileId) -> Session {
    replica
        .host
        .native_human_session(&replica.owner, profile)
        .unwrap()
}
fn manage(
    replica: &Replica,
    profile: ProfileId,
    action: MemberAction,
) -> Result<MemberResult, HostError> {
    replica
        .host
        .manage_member(&replica.owner, &human(replica, profile), profile, action)
}
fn publish(replica: &Replica, profile: ProfileId, name: &str, grant: Option<Uuid>) -> Member {
    let event = manage(
        replica,
        profile,
        MemberAction::Publish {
            name: name.into(),
            alias: "".into(),
            grant_id: grant,
            program: false,
        },
    )
    .unwrap()
    .event_id
    .unwrap();
    replica
        .host
        .members(&human(replica, profile), profile)
        .unwrap()
        .members
        .into_iter()
        .find(|card| card.event_id == event)
        .unwrap()
}
fn trust(replica: &Replica, profile: ProfileId, card: &Member) {
    manage(
        replica,
        profile,
        MemberAction::Trust {
            event_id: card.event_id,
            fingerprint: card.fingerprint.clone(),
        },
    )
    .unwrap();
}
fn message(profile: ProfileId, text: &str, tags: Vec<String>) -> CaptureCommand {
    CaptureCommand {
        profile_id: profile,
        command_id: CommandId::new(),
        event_id: EventId::new(),
        occurred_at_ms: 1_800_000_000_000,
        text: text.into(),
        tags,
        originals: vec![],
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnected_mentions_survive_restart_and_replay_without_agent_key_transfer() {
    let mut pc = Replica::new("192.0.2.181:43344");
    let pad = Replica::new("192.0.2.182:43344");
    let profile = ProfileId::new();
    let other = ProfileId::new();
    pc.host
        .provision_profile(&pc.owner, profile, "Lab")
        .unwrap();
    pc.host
        .provision_profile(&pc.owner, other, "Private")
        .unwrap();
    join(&pad, &pc, &pc.invite(profile)).await;
    let agent_id = AgentId::new();
    let grant = pc
        .host
        .grant(
            &pc.owner,
            GrantRequest {
                profile_id: profile,
                kind: GrantKind::AgentNote,
                agent_id: Some(agent_id),
            },
        )
        .unwrap();
    let agent = publish(&pc, profile, "小林", Some(grant.grant_id));
    let author = publish(&pad, profile, "小林", None);
    assert_ne!(agent.subject, author.subject);
    let session = human(&pad, profile);
    let command = message(
        profile,
        "🌱 @小林 @小林",
        vec![
            format!("ref1:member:{}:3:3", agent.subject),
            format!("ref1:member:{}:7:3", agent.subject),
        ],
    );
    sync(&pad, &pc, profile).await;
    assert!(pad.host.capture(&session, &command).is_err());
    assert!(
        manage(
            &pad,
            profile,
            MemberAction::Trust {
                event_id: agent.event_id,
                fingerprint: "wrong".into()
            }
        )
        .is_err()
    );
    trust(&pad, profile, &agent);
    trust(&pc, profile, &author);
    let pc_agent = pc.host.authenticate(&grant.token).unwrap();
    assert!(pc.host.members(&pc_agent, other).is_err());
    assert!(
        pc.host
            .mentions(&pc_agent, other, &EventQuery::default())
            .is_err()
    );
    let location = pc.address;
    pc.restart_at(&location.to_string()).await;
    assert!(pc.host.members(&pc_agent, profile).is_err());
    let pc_agent = pc.host.authenticate(&grant.token).unwrap();
    let renamed = publish(&pc, profile, "总结同学", Some(grant.grant_id));
    assert_eq!(agent.subject, renamed.subject);
    assert_eq!(agent.public_key, renamed.public_key);
    let saved = pad.host.capture(&session, &command).unwrap();
    assert!(pad.host.capture(&session, &command).unwrap().replayed);
    pad.host
        .capture(&session, &message(profile, "@小林", vec![]))
        .unwrap();
    assert!(
        pad.host
            .capture(
                &session,
                &message(profile, "@小林", vec![format!("to1:{}", agent.subject)])
            )
            .is_err()
    );
    assert!(
        pc.host
            .mentions(&pc_agent, profile, &EventQuery::default())
            .unwrap()
            .items
            .is_empty()
    );
    sync(&pc, &pad, profile).await;
    sync(&pad, &pc, profile).await;
    let inbox = pc
        .host
        .mentions(&pc_agent, profile, &EventQuery::default())
        .unwrap();
    assert_eq!(inbox.items.len(), 1);
    assert_eq!(inbox.items[0].event_id, saved.event_id);
    assert_eq!(inbox.items[0].author_id, author.subject);
    assert_eq!(inbox.items[0].device_id, pad.host.device_id);
    assert_eq!(
        inbox.items[0]
            .tags
            .iter()
            .filter(|tag| tag.starts_with("to1:"))
            .count(),
        1
    );
    let response = pc
        .host
        .capture(
            &pc_agent,
            &message(
                profile,
                "@小林 结果",
                vec![format!("ref1:member:{}:0:3", author.subject)],
            ),
        )
        .unwrap();
    sync(&pad, &pc, profile).await;
    let reply = pad
        .host
        .mentions(&session, profile, &EventQuery::default())
        .unwrap();
    assert_eq!(reply.items.len(), 1);
    assert_eq!(reply.items[0].event_id, response.event_id);
    assert_eq!(reply.items[0].author_id, agent.subject);
    assert_eq!(reply.items[0].author_kind, AuthorKind::AgentNote);
    assert_eq!(reply.items[0].device_id, pc.host.device_id);
    let shadow = pad
        .host
        .grant(
            &pad.owner,
            GrantRequest {
                profile_id: profile,
                kind: GrantKind::AgentNote,
                agent_id: Some(agent_id),
            },
        )
        .unwrap();
    let duplicate = pad.host.authenticate(&shadow.token).unwrap();
    assert!(
        manage(
            &pad,
            profile,
            MemberAction::Publish {
                grant_id: Some(shadow.grant_id),
                program: false,
                name: "冒名".into(),
                alias: "".into(),
            }
        )
        .is_err()
    );
    assert!(
        pad.host
            .mentions(&duplicate, profile, &EventQuery::default())
            .map_or(true, |page| page.items.is_empty()),
        "a matching UUID on a non-holder must not inherit the inbox"
    );
    let third = Replica::new("192.0.2.185:43344");
    join(&third, &pad, &pad.invite(profile)).await;
    let other_key = third
        .host
        .grant(
            &third.owner,
            GrantRequest {
                profile_id: profile,
                kind: GrantKind::AgentNote,
                agent_id: Some(agent_id),
            },
        )
        .unwrap();
    let other_card = publish(&third, profile, "同名同号", Some(other_key.grant_id));
    assert_eq!(other_card.subject, agent.subject);
    assert_ne!(other_card.public_key, agent.public_key);
    sync(&pad, &third, profile).await;
    trust(&third, profile, &author);
    let witness = third.host.authenticate(&other_key.token).unwrap();
    assert_eq!(
        third
            .host
            .verified_authors(&witness, profile, &[saved.event_id])
            .unwrap(),
        vec![saved.event_id]
    );
    assert!(
        third
            .host
            .mentions(&witness, profile, &EventQuery::default())
            .unwrap()
            .items
            .is_empty()
    );
    assert!(
        manage(
            &pad,
            profile,
            MemberAction::Trust {
                event_id: other_card.event_id,
                fingerprint: other_card.fingerprint
            }
        )
        .is_err()
    );
    third.stop().await;
    let cards = pad.host.members(&session, profile).unwrap();
    assert!(
        cards
            .members
            .iter()
            .any(|card| card.subject == agent.subject && card.alias == "总结同学" && card.trusted)
    );
    {
        let state = pad.host.active_state().unwrap();
        let store = crate::resources(&state).unwrap();
        let count: i64 = store
            .persistence
            .auth
            .query_row(
                "SELECT count(*) FROM member_keys WHERE id=?1",
                [agent.subject.to_string()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }
    pc.host.revoke_grant(&pc.owner, grant.grant_id).unwrap();
    assert!(
        pc.host
            .mentions(&pc_agent, profile, &EventQuery::default())
            .is_err()
    );
    assert!(
        pc.host
            .capture(&pc_agent, &message(profile, "forbidden", vec![]))
            .is_err()
    );
    pc.stop().await;
    pad.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn identity_login_needs_explicit_pin_and_single_use_challenge() {
    let pc = Replica::new("192.0.2.183:43344");
    let mut pad = Replica::new("192.0.2.184:43344");
    let profile = ProfileId::new();
    pc.host
        .provision_profile(&pc.owner, profile, "Shared")
        .unwrap();
    join(&pad, &pc, &pc.invite(profile)).await;
    let owner = publish(&pc, profile, "本人的身份", None);
    let local = human(&pad, profile);
    let original_id = pad.host.profile_writer(&local, profile).unwrap().author_id;
    let original = message(profile, "before enrollment", vec![]);
    pad.host.capture(&human(&pad, profile), &original).unwrap();
    let old = original.event_id;
    publish(&pad, profile, "local first", None);
    assert!(
        pad.host
            .capture(&human(&pad, profile), &original)
            .unwrap()
            .replayed
    );
    let mut different = original.clone();
    different.text.push('!');
    assert!(pad.host.capture(&human(&pad, profile), &different).is_err());
    sync(&pc, &pad, profile).await;
    assert!(
        manage(
            &pad,
            profile,
            MemberAction::RequestLogin {
                subject: owner.subject
            }
        )
        .is_err()
    );
    trust(&pad, profile, &owner);
    let request = manage(
        &pad,
        profile,
        MemberAction::RequestLogin {
            subject: owner.subject,
        },
    )
    .unwrap();
    let packet = request.packet.unwrap();
    assert!(
        manage(
            &pc,
            profile,
            MemberAction::ApproveLogin {
                request: packet.clone(),
                check: "wrong".into()
            }
        )
        .is_err()
    );
    let approve = || MemberAction::ApproveLogin {
        request: packet.clone(),
        check: request.check.clone().unwrap(),
    };
    let reply = manage(&pc, profile, approve()).unwrap().packet.unwrap();
    assert!(manage(&pc, profile, approve()).is_err());
    let accept = || MemberAction::AcceptLogin {
        response: reply.clone(),
    };
    // An occupied UI must not consume the pending, already approved login.
    assert!(
        pad.host
            .manage_member_if(&pad.owner, &local, profile, accept(), |id| id
                != owner.subject)
            .is_err()
    );
    assert_eq!(
        pad.host.profile_writer(&local, profile).unwrap().author_id,
        original_id
    );
    manage(&pad, profile, accept()).unwrap();
    assert!(manage(&pad, profile, accept()).is_err());
    let pad_member = publish(&pad, profile, "平板署名", None);
    assert_eq!(pad_member.subject, owner.subject);
    assert_eq!(pad_member.public_key, owner.public_key);
    assert_ne!(pad_member.instance_id, owner.instance_id);
    let location = pad.address;
    pad.restart_at(&location.to_string()).await;
    assert_eq!(
        pad.host
            .profile_writer(&human(&pad, profile), profile)
            .unwrap()
            .author_id,
        owner.subject
    );
    let primary = human(&pad, profile);
    let choices = pad.host.window_identities(&pad.owner, profile).unwrap();
    assert_eq!(choices.len(), 2);
    assert!(
        choices
            .iter()
            .any(|item| item.subject == owner.subject && item.current)
    );
    assert!(
        pad.host
            .window_identity(&pad.owner, &primary, profile, Uuid::new_v4())
            .is_err()
    );
    let secondary = pad
        .host
        .window_identity(&pad.owner, &primary, profile, original_id)
        .unwrap();
    let enrolled = pad
        .host
        .window_identity(&pad.owner, &primary, profile, owner.subject)
        .unwrap();
    let grant = pad
        .host
        .grant(
            &pad.owner,
            GrantRequest {
                profile_id: profile,
                kind: GrantKind::Human,
                agent_id: None,
            },
        )
        .unwrap();
    let cli = pad.host.authenticate(&grant.token).unwrap();
    assert!(
        pad.host
            .window_identity(&pad.owner, &cli, profile, owner.subject)
            .is_err()
    );
    assert!(
        pad.host
            .window_identity(&pad.owner, &primary, ProfileId::new(), owner.subject)
            .is_err()
    );
    let from_second = message(profile, "from the second window", vec![]);
    let saved = pad.host.capture(&secondary, &from_second).unwrap();
    let key = format!("exomind:beta:drafts:{}", pad.host.device_id);
    pad.host
        .compare_window_intent(&secondary, profile, &key, None, "{\"drafts\":{}}")
        .unwrap();
    assert_eq!(
        pad.host
            .read_window_intent(&secondary, profile, &key)
            .unwrap()
            .as_deref(),
        Some("{\"drafts\":{}}")
    );
    assert_eq!(
        pad.host
            .read_window_intent(&enrolled, profile, &key)
            .unwrap(),
        None
    );
    assert_eq!(pad.host.read_local_intent(&pad.owner, &key).unwrap(), None);
    assert!(
        pad.host
            .compare_window_intent(&secondary, profile, &key, None, "{}")
            .is_err()
    );
    assert!(
        pad.host
            .read_window_intent(&secondary, profile, "exomind:beta:summary-consent:any")
            .is_err()
    );
    let row = pad
        .host
        .events_page(&primary, profile, &EventQuery::default())
        .unwrap()
        .items
        .into_iter()
        .find(|row| row.event_id == saved.event_id)
        .unwrap();
    assert_eq!(
        row.author_id, original_id,
        "the second window chose the local identity"
    );
    let replay = pad.host.capture(&cli, &from_second).unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.local_seq, saved.local_seq);
    assert!(pad.host.capture(&primary, &from_second).is_err());
    let independent = message(profile, &from_second.text, vec![]);
    assert_ne!(
        pad.host.capture(&primary, &independent).unwrap().event_id,
        saved.event_id
    );
    assert_eq!(
        pad.host
            .profile_writer(&primary, profile)
            .unwrap()
            .author_id,
        owner.subject
    );
    let new = pad.record(profile, "signed");
    sync(&pc, &pad, profile).await;
    trust(&pc, profile, &pad_member);
    assert_eq!(
        pc.host
            .verified_authors(&human(&pc, profile), profile, &[old, new])
            .unwrap(),
        vec![new]
    );
    assert!(
        pad.host
            .manage_member_if(
                &pad.owner,
                &primary,
                profile,
                MemberAction::LocalIdentity,
                |id| id != original_id
            )
            .is_err()
    );
    assert_eq!(
        pad.host
            .profile_writer(&primary, profile)
            .unwrap()
            .author_id,
        owner.subject
    );
    manage(&pad, profile, MemberAction::LocalIdentity).unwrap();
    assert_eq!(
        pad.host
            .profile_writer(&enrolled, profile)
            .unwrap()
            .author_id,
        owner.subject
    );
    assert_eq!(
        pad.host
            .profile_writer(&secondary, profile)
            .unwrap()
            .author_id,
        original_id
    );
    pad.host
        .revoke_grant(
            &pad.owner,
            match primary.authority {
                crate::Authority::Grant(id) => id,
                _ => unreachable!(),
            },
        )
        .unwrap();
    assert!(
        pad.host
            .capture(&secondary, &message(profile, "revoked", vec![]))
            .is_err()
    );
    assert_ne!(
        pad.host
            .profile_writer(&human(&pad, profile), profile)
            .unwrap()
            .author_id,
        owner.subject
    );
    pc.stop().await;
    pad.stop().await;
}
