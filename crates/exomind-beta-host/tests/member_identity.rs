use exomind_beta_host::{BetaHost, HostError};
use tempfile::TempDir;

fn isolated() -> TempDir {
    tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap()
}

#[test]
fn instance_survives_upgrade_and_restart_but_a_copy_is_not_the_original() {
    let source = isolated();
    let profile = exomind_core::ProfileId::new();
    let host = BetaHost::open(source.path()).unwrap();
    let owner = host.owner_session().unwrap();
    host.provision_profile(&owner, profile, "original").unwrap();
    let initial = host.status().unwrap();
    host.stop().unwrap();
    drop(host);
    let auth = rusqlite::Connection::open(source.path().join("host-auth.sqlite3")).unwrap();
    auth.execute_batch("DROP TABLE IF EXISTS member_instance;")
        .unwrap();
    drop(auth);
    let upgraded = BetaHost::open(source.path()).unwrap();
    let before = upgraded.status().unwrap();
    assert_eq!(before.device_id, initial.device_id);
    assert_ne!(before.instance_id, before.runtime_id);
    assert_ne!(before.instance_id.to_string(), before.device_id.to_string());
    upgraded.stop().unwrap();
    drop(upgraded);
    let reopened = BetaHost::open(source.path()).unwrap();
    let after = reopened.status().unwrap();
    assert_ne!(before.runtime_id, after.runtime_id);
    assert_eq!(before.instance_id, after.instance_id);
    assert_eq!(
        reopened
            .profiles(&reopened.owner_session().unwrap())
            .unwrap()[0]
            .profile_id,
        profile
    );
    reopened.stop().unwrap();
    drop(reopened);
    let other = isolated();
    for file in [
        "host-auth.sqlite3",
        "host-lock.sqlite3",
        "connection.beta.json",
    ] {
        std::fs::copy(source.path().join(file), other.path().join(file)).unwrap();
    }
    std::fs::create_dir(other.path().join("core")).unwrap();
    std::fs::copy(
        source.path().join("core/beta-core.sqlite3"),
        other.path().join("core/beta-core.sqlite3"),
    )
    .unwrap();
    assert!(matches!(
        BetaHost::open(other.path()),
        Err(HostError::InvalidRoot)
    ));
}
