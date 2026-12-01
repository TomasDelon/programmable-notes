use super::*;
use crate::transaction_tests::private_bus;
use std::{fs, process::Command};

const PAYLOAD: &[u8] = b"Synthetic inert package fixture";
fn record() -> Record {
    Record {
        schema: 1,
        attempt: uuid::Uuid::new_v4().to_string(),
        uid: unsafe { libc::geteuid() },
        bus_id: "1".repeat(32),
        daemon_owner: ":1.1".into(),
        transaction: "/45_dafeca".into(),
        before: "1.2.2-1".into(),
        running: "1.2.2".into(),
        expected: "1.2.3".into(),
        digest: hash(PAYLOAD),
        terminal: None,
    }
}

#[test]
fn process_death_keeps_exact_intent_and_prevents_another_dispatch() {
    const CHILD: &str = "PN_UPDATE_INTENT_TEST_CHILD";
    if let Some(root) = std::env::var_os(CHILD) {
        let store = Store::open(std::path::Path::new(&root), true)
            .unwrap()
            .unwrap();
        store.stage(PAYLOAD).unwrap();
        store.save(&record()).unwrap();
        // Exit without running destructors, as when the desktop process dies after dispatch.
        std::process::exit(73);
    }
    let root = tempfile::tempdir().unwrap();
    let child=Command::new(std::env::current_exe().unwrap()).args(["--exact","restart::interrupted_update::process_death_keeps_exact_intent_and_prevents_another_dispatch"])
        .env(CHILD,root.path()).status().unwrap();
    assert_eq!(child.code(), Some(73));
    let store = Store::open(root.path(), false).unwrap().unwrap();
    assert!(
        Store::open(root.path(), false).is_err(),
        "Another process cannot replace the intent"
    );
    let saved = store.record().unwrap().unwrap();
    store.verify_stage(&saved).unwrap();
    assert_eq!(saved.transaction, "/45_dafeca");
    assert_eq!(saved.terminal, None);
    assert!(store.stage(b"replacement").is_err());
    assert_eq!(fs::read(store.package_path()).unwrap(), PAYLOAD);
}

#[test]
fn failed_post_dispatch_query_is_unconfirmed_and_keeps_exact_staged_bytes() {
    for initial in [
        Ok(Installation::Installed),
        Ok(Installation::Cancelled),
        Err("terminal error".into()),
    ] {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path(), true).unwrap().unwrap();
        let mut intent = record();
        store.stage(PAYLOAD).unwrap();
        store.save(&intent).unwrap();
        assert_eq!(
            finish_installation(&store, &mut intent, initial, None).unwrap(),
            Installation::Unconfirmed
        );
        assert!(store.record().unwrap().unwrap().terminal.is_none());
        store.verify_stage(&intent).unwrap();
    }
}
#[test]
fn confirmed_query_preserves_authoritative_outcome_and_cleans_only_our_stage() {
    for (initial, observed, expected) in [
        (
            Ok(Installation::Installed),
            "1.2.3",
            Ok(Installation::Installed),
        ),
        (
            Ok(Installation::Cancelled),
            "1.2.2-1",
            Ok(Installation::Cancelled),
        ),
        (
            Err("terminal failure".into()),
            "1.2.2-1",
            Err("terminal failure".into()),
        ),
    ] {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path(), true).unwrap().unwrap();
        let mut intent = record();
        store.stage(PAYLOAD).unwrap();
        store.save(&intent).unwrap();
        assert_eq!(
            finish_installation(&store, &mut intent, initial, Some(observed)),
            expected
        );
        if expected == Ok(Installation::Installed) {
            let saved = store.record().unwrap().unwrap();
            assert_eq!(saved.terminal, Some(Terminal::Installed));
            assert!(!saved.matches_installation(Terminal::Installed, "1.2.3", "1.2.2"));
            assert!(saved.matches_installation(Terminal::Installed, "1.2.3", "1.2.3"));
        } else {
            assert!(store.record().unwrap().is_none());
            assert!(!store.package_path().exists());
        }
    }
}
#[tokio::test]
async fn fresh_inactive_check_is_read_only_and_rejects_corrupt_or_redirected_state() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    assert_eq!(
        reconcile_interrupted(root.path().to_owned(), "1.2.2".into()).await,
        RestartState::Clear
    );
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
    let store = Store::open(root.path(), true).unwrap().unwrap();
    store.stage(PAYLOAD).unwrap();
    store.save(&record()).unwrap();
    drop(store);
    fs::write(root.path().join("system-update/attempt.json"), b"broken").unwrap();
    assert_eq!(
        reconcile_interrupted(root.path().to_owned(), "1.2.2".into()).await,
        RestartState::Unconfirmed
    );
    assert_eq!(
        fs::read(root.path().join("system-update/candidate.deb")).unwrap(),
        PAYLOAD
    );
    let outside = tempfile::tempdir().unwrap();
    symlink(
        root.path().join("system-update"),
        outside.path().join("system-update"),
    )
    .unwrap();
    assert_eq!(
        reconcile_interrupted(outside.path().to_owned(), "1.2.2".into()).await,
        RestartState::Unconfirmed
    );
}

struct Manager;
#[zbus::interface(name = "org.freedesktop.PackageKit")]
impl Manager {
    fn get_transaction_list(&self) -> Vec<OwnedObjectPath> {
        vec![]
    }
    fn create_transaction(&self) -> OwnedObjectPath {
        "/history".try_into().unwrap()
    }
}
struct History;
#[zbus::interface(name = "org.freedesktop.PackageKit.Transaction")]
impl History {
    async fn get_old_transactions(
        &self,
        number: u32,
        #[zbus(signal_emitter)] e: zbus::object_server::SignalEmitter<'_>,
    ) {
        assert_eq!(number, HISTORY_LIMIT);
        for (id, uid, role, success) in [
            (
                "/45_dafeca",
                unsafe { libc::geteuid() },
                INSTALL_FILES,
                true,
            ),
            ("/wronguid", u32::MAX, INSTALL_FILES, true),
            ("/wrongrole", unsafe { libc::geteuid() }, 0, true),
            (
                "/46_dafeca",
                unsafe { libc::geteuid() },
                INSTALL_FILES,
                false,
            ),
        ] {
            e.emit(
                TRANSACTION,
                "Transaction",
                &(
                    OwnedObjectPath::try_from(id).unwrap(),
                    "time",
                    success,
                    role,
                    0u32,
                    "",
                    uid,
                    "fixture",
                ),
            )
            .await
            .unwrap();
        }
        e.emit(TRANSACTION, "Finished", &(1u32, 0u32))
            .await
            .unwrap();
    }
}
#[tokio::test]
async fn private_history_requires_the_exact_job_role_uid_bus_and_daemon() {
    let (_bus, address) = private_bus();
    let server = zbus::connection::Builder::address(address.as_str())
        .unwrap()
        .name(SERVICE)
        .unwrap()
        .serve_at(MANAGER, Manager)
        .unwrap()
        .serve_at("/history", History)
        .unwrap()
        .build()
        .await
        .unwrap();
    let client = zbus::connection::Builder::address(address.as_str())
        .unwrap()
        .build()
        .await
        .unwrap();
    let mut intent = record();
    intent.bus_id = client.server_guid().as_str().to_owned();
    intent.daemon_owner = server.unique_name().unwrap().to_string();
    for (id, expected) in [
        ("/45_dafeca", Some(Terminal::Installed)),
        ("/46_dafeca", Some(Terminal::Previous)),
        ("/wronguid", None),
        ("/wrongrole", None),
        ("/missing", None),
    ] {
        intent.transaction = id.into();
        let result = tokio::time::timeout(Duration::from_secs(3), observe(&client, &intent))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result, expected);
    }
    intent.transaction = "/45_dafeca".into();
    intent.daemon_owner = ":1.999".into();
    assert_eq!(observe(&client, &intent).await.unwrap(), None);
    intent.daemon_owner = server.unique_name().unwrap().to_string();
    intent.bus_id = "0".repeat(32);
    assert_eq!(observe(&client, &intent).await.unwrap(), None);
}

#[test]
fn pinned_stage_metadata_survives_replaced_directory_and_rejects_wrong_identity() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path(), true).unwrap().unwrap();
    let real = crate::deb_tests::package("programmable-notes", "amd64", "1.2.3");
    let bytes = fs::read(real.path().join("candidate.deb")).unwrap();
    store.stage(&bytes).unwrap();
    let dir = root.path().join("system-update");
    fs::rename(&dir, root.path().join("original")).unwrap();
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("candidate.deb"), b"unrelated replacement").unwrap();
    store.inspect_package(&hash(&bytes), "1.2.3").unwrap();
    assert!(store.inspect_package(&hash(&bytes), "1.2.4").is_err());
    assert_eq!(
        fs::read(dir.join("candidate.deb")).unwrap(),
        b"unrelated replacement"
    );
}

#[tokio::test]
async fn unavailable_privileged_handoff_stops_before_staging_or_system_bus() {
    let root = tempfile::tempdir().unwrap();
    let result = install_with_packagekit(
        PAYLOAD.into(),
        "1.2.3".into(),
        root.path().to_owned(),
        "1.2.2".into(),
    )
    .await;
    assert!(result.unwrap_err().contains("handoff"));
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
}

#[test]
fn contradictory_versions_and_arbitrary_transaction_paths_cannot_be_saved() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path(), true).unwrap().unwrap();
    let mut intent = record();
    intent.transaction = "/arbitrary".into();
    assert!(store.save(&intent).is_err());
    let mut intent = record();
    intent.before = intent.expected.clone();
    assert!(store.save(&intent).is_err());
    let mut intent = record();
    intent.running = "2.0.0".into();
    assert!(store.save(&intent).is_err());
}

#[tokio::test]
async fn reopened_settings_reconciles_actual_stage_private_history_and_package_database_observation(
) {
    let (_bus, address) = private_bus();
    let server = zbus::connection::Builder::address(address.as_str())
        .unwrap()
        .name(SERVICE)
        .unwrap()
        .serve_at(MANAGER, Manager)
        .unwrap()
        .serve_at("/history", History)
        .unwrap()
        .build()
        .await
        .unwrap();
    let client = zbus::connection::Builder::address(address.as_str())
        .unwrap()
        .build()
        .await
        .unwrap();
    let package = crate::deb_tests::package("programmable-notes", "amd64", "1.2.3");
    let bytes = fs::read(package.path().join("candidate.deb")).unwrap();
    for (job, cached, database, running, outcome) in [
        (
            "/45_dafeca",
            None,
            Some("1.2.3"),
            "1.2.3",
            RestartState::Installed,
        ),
        (
            "/46_dafeca",
            None,
            Some("1.2.2-1"),
            "1.2.2",
            RestartState::Previous,
        ),
        (
            "/45_dafeca",
            None,
            Some("1.2.3"),
            "1.2.2",
            RestartState::Unconfirmed,
        ),
        (
            "/45_dafeca",
            None,
            Some("1.2.2-1"),
            "1.2.3",
            RestartState::Unconfirmed,
        ),
        (
            "/45_dafeca",
            Some(Terminal::Previous),
            Some("1.2.3"),
            "1.2.3",
            RestartState::Unconfirmed,
        ),
        (
            "/47_missing",
            Some(Terminal::Installed),
            Some("1.2.3"),
            "1.2.3",
            RestartState::Unconfirmed,
        ),
        ("/45_dafeca", None, None, "1.2.3", RestartState::Unconfirmed),
    ] {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path(), true).unwrap().unwrap();
        let mut intent = record();
        intent.bus_id = client.server_guid().as_str().to_owned();
        intent.daemon_owner = server.unique_name().unwrap().to_string();
        intent.transaction = job.into();
        intent.terminal = cached;
        intent.digest = hash(&bytes);
        store.stage(&bytes).unwrap();
        store.save(&intent).unwrap();
        drop(store);
        let dir = root.path().join("system-update");
        let saved = fs::read(dir.join("attempt.json")).unwrap();
        let connection = &client;
        let observed = std::sync::atomic::AtomicBool::new(false);
        let queried = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let saw_query = queried.clone();
        let saw_history = &observed;
        let raw = reconcile_with(
            root.path().to_owned(),
            running.into(),
            |intent| async move {
                let value = observe(connection, &intent).await?;
                saw_history.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(value)
            },
            move || {
                saw_query.store(true, std::sync::atomic::Ordering::SeqCst);
                database
                    .map(str::to_owned)
                    .ok_or_else(|| String::from(ERROR))
            },
        )
        .await;
        let result = match raw {
            Ok(state) => state,
            Err(_) if database.is_none() => RestartState::Unconfirmed,
            Err(error) => panic!(
                "job={job}, history={}, database={}: {error}",
                observed.load(std::sync::atomic::Ordering::SeqCst),
                queried.load(std::sync::atomic::Ordering::SeqCst)
            ),
        };
        assert_eq!(
            result,
            outcome,
            "job={job}, history={}, database={}",
            observed.load(std::sync::atomic::Ordering::SeqCst),
            queried.load(std::sync::atomic::Ordering::SeqCst)
        );
        if result == RestartState::Unconfirmed {
            assert_eq!(fs::read(dir.join("attempt.json")).unwrap(), saved);
            assert_eq!(fs::read(dir.join("candidate.deb")).unwrap(), bytes);
        } else {
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        }
    }
}
