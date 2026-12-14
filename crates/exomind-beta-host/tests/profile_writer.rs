use exomind_beta_host::{BetaHost, GrantKind, GrantRequest, HostError};
use exomind_core::{
    AgentId, AuthorKind, CaptureCommand, CommandId, EventId, EventQuery, ProfileId,
};

fn isolated_root() -> tempfile::TempDir {
    let parent = std::env::temp_dir().canonicalize().unwrap();
    tempfile::tempdir_in(parent).unwrap()
}

#[tokio::test]
async fn http_writer_exposes_only_the_authorized_public_attribution() {
    let directory = isolated_root();
    let host = std::sync::Arc::new(BetaHost::open(&directory.path().join("http")).unwrap());
    let server = exomind_beta_host::serve(host.clone(), "127.0.0.1:0".parse().unwrap())
        .await
        .unwrap();
    let owner = host.owner_session().unwrap();
    let profile = ProfileId::new();
    host.provision_profile(&owner, profile, "Shared").unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let url = format!("http://{}/beta/v1/profiles/{profile}/writer", server.addr());
    assert_eq!(client.get(&url).send().await.unwrap().status(), 401);
    for kind in [GrantKind::Human, GrantKind::AgentNote, GrantKind::Observer] {
        let grant = host
            .grant(
                &owner,
                GrantRequest {
                    profile_id: profile,
                    kind,
                    agent_id: (kind == GrantKind::AgentNote).then(AgentId::new),
                },
            )
            .unwrap();
        let response = client
            .get(&url)
            .bearer_auth(&grant.token)
            .send()
            .await
            .unwrap();
        let endpoint = format!("http://{}/beta/v1/profiles/{profile}", server.addr());
        let mentions = client
            .get(format!("{endpoint}/mentions"))
            .bearer_auth(&grant.token)
            .send()
            .await
            .unwrap();
        assert_eq!(
            mentions.status(),
            if kind == GrantKind::Observer {
                403
            } else {
                200
            }
        );
        let directory = client
            .get(format!("{endpoint}/members"))
            .bearer_auth(&grant.token)
            .send()
            .await
            .unwrap();
        assert_eq!(directory.status(), 200);
        let body: serde_json::Value = directory.json().await.unwrap();
        assert!(body["members"].as_array().unwrap().is_empty());
        assert_eq!(body["profile_id"], profile.to_string());
        if kind == GrantKind::Observer {
            assert_eq!(response.status(), 403);
            continue;
        }
        assert_eq!(response.status(), 200);
        let body: serde_json::Value = response.json().await.unwrap();
        let session = host.authenticate(&grant.token).unwrap();
        let expected = host.profile_writer(&session, profile).unwrap();
        assert_eq!(body, serde_json::to_value(expected).unwrap());
        assert_eq!(body.as_object().unwrap().len(), 4);
        host.revoke_grant(&owner, grant.grant_id).unwrap();
        assert_eq!(
            client
                .get(format!("{endpoint}/mentions"))
                .bearer_auth(&grant.token)
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        let stale = client
            .get(&url)
            .bearer_auth(&grant.token)
            .send()
            .await
            .unwrap();
        assert_eq!(stale.status(), 401);
    }
    server.stop().await.unwrap();
}

#[test]
fn writer_matches_persisted_attribution_and_cannot_outlive_the_grant() {
    let directory = isolated_root();
    let host = BetaHost::open(&directory.path().join("host")).unwrap();
    let owner = host.owner_session().unwrap();
    let profile = ProfileId::new();
    let unrelated = ProfileId::new();
    for id in [profile, unrelated] {
        host.provision_profile(&owner, id, "Synthetic").unwrap();
    }
    let human = host.native_human_session(&owner, profile).unwrap();
    let person = host.profile_writer(&human, profile).unwrap();
    assert_eq!(person.author_kind, AuthorKind::Human);
    assert!(matches!(
        host.profile_writer(&human, unrelated),
        Err(HostError::Forbidden)
    ));
    let grant = host
        .grant(
            &owner,
            GrantRequest {
                profile_id: profile,
                kind: GrantKind::AgentNote,
                agent_id: Some(AgentId::new()),
            },
        )
        .unwrap();
    let agent = host.authenticate(&grant.token).unwrap();
    let writer = host.profile_writer(&agent, profile).unwrap();
    assert_eq!(writer.author_kind, AuthorKind::AgentNote);
    assert_ne!(writer.author_id, person.author_id);
    assert_eq!(writer.device_id, person.device_id);
    let command = CaptureCommand {
        command_id: CommandId::new(),
        event_id: EventId::new(),
        profile_id: profile,
        occurred_at_ms: 1_800_000_000_000,
        text: "Written by the agent".into(),
        tags: vec!["外心交接.v1".into(), "action.receive".into()],
        originals: vec![],
    };
    assert!(matches!(host.capture(&agent, &command), Err(HostError::Forbidden)));
    let command = CaptureCommand { tags: vec!["agent-reply".into()], ..command };
    host.capture(&agent, &command).unwrap();
    let page = host
        .events_page_with_tag(&human, profile, &EventQuery::default(), Some("agent-reply"))
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].author_id, writer.author_id);
    assert_eq!(page.items[0].author_kind, writer.author_kind);
    assert_eq!(page.items[0].device_id, writer.device_id);
    host.revoke_grant(&owner, grant.grant_id).unwrap();
    assert!(matches!(
        host.profile_writer(&agent, profile),
        Err(HostError::Unauthorized)
    ));
    assert!(matches!(
        host.capture(&agent, &command),
        Err(HostError::Unauthorized)
    ));
    host.stop().unwrap();
}
