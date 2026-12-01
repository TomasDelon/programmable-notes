#![cfg(target_os = "linux")]
use native_documents::{
    configure_file_moves, new_vault_session_token, FileMoveOutcome, Store, Vault,
};
use std::{
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt},
};

#[test]
fn file_move_confirms_durable_same_grant_and_refuses_occupied_destination() {
    let dir = std::env::temp_dir().join(format!(
        "pn-file-move-{}",
        new_vault_session_token().unwrap()
    ));
    fs::create_dir(&dir).unwrap();
    let vault_path = dir.join("vault");
    fs::create_dir_all(vault_path.join("folder")).unwrap();
    let vault = Vault::select_authorized(&vault_path).unwrap();
    let mut store = Store::default();
    let bytes = "\u{feff}# Draft\r\n<Exact />\r\n";
    let doc = store.create_vault(&vault, "one.mdx", bytes).unwrap();
    let occupant = store
        .create_vault(&vault, "occupied.md", "occupant")
        .unwrap();
    let operation = |id: &str, seq: u64| format!("{}{:016x}", &id[..16], seq);
    let perform = |store: &mut Store, path: &str, operation: &str| {
        store.move_vault_file(&vault, &doc.id, &doc.revision, "one.mdx", path, operation)
    };
    assert!(matches!(
        perform(&mut store, "folder/next.mdx", &operation(&doc.id, 0)),
        FileMoveOutcome::Refused
    ));
    fs::write(dir.join("unavailable"), b"occupied").unwrap();
    assert!(configure_file_moves(&dir.join("unavailable")).is_err());
    assert!(store
        .save(&occupant.id, &occupant.revision, "must not publish")
        .is_err());
    assert_eq!(
        fs::read(vault_path.join("occupied.md")).unwrap(),
        occupant.source.as_bytes()
    );
    configure_file_moves(&dir.join("private")).unwrap();
    assert!(matches!(
        perform(&mut store, "occupied.md", &operation(&doc.id, 1)),
        FileMoveOutcome::Refused
    ));
    assert_eq!(
        fs::read(vault_path.join("occupied.md")).unwrap(),
        occupant.source.as_bytes()
    );
    let mut second = Store::default();
    let pending_source = second.prepare_save_as(&vault_path.join("one.mdx")).unwrap();
    let pending_dest = second
        .prepare_save_as(&vault_path.join("folder/next.mdx"))
        .unwrap();
    let old_grant = second
        .open_vault(&vault, &["one.mdx".into()])
        .unwrap()
        .pop()
        .unwrap();
    let inspected_early = &operation(&doc.id, 2);
    assert!(matches!(
        store.inspect_vault_file_move(
            &vault,
            &doc.id,
            &doc.revision,
            "one.mdx",
            "never.md",
            inspected_early
        ),
        FileMoveOutcome::Refused
    ));
    assert!(matches!(
        store.move_vault_file(
            &vault,
            &doc.id,
            &doc.revision,
            "one.mdx",
            "never.md",
            inspected_early
        ),
        FileMoveOutcome::Uncertain
    ));
    assert!(!vault_path.join("never.md").exists());
    // A later-sequenced operation on another grant may finish while A drains an earlier save.
    assert!(matches!(
        store.inspect_vault_file_move(
            &vault,
            &occupant.id,
            &occupant.revision,
            "occupied.md",
            "other.md",
            &operation(&occupant.id, 255)
        ),
        FileMoveOutcome::Refused
    ));
    let undelivered = store
        .create_vault(&vault, "undelivered.md", "draft")
        .unwrap();
    let unused = operation(&undelivered.id, 1);
    for _ in 0..2 {
        store
            .release_file_move_for_recovery(
                &vault,
                &undelivered.id,
                &undelivered.revision,
                "undelivered.md",
                "never-created.md",
                &unused,
            )
            .unwrap();
    }
    assert_eq!(
        store.move_vault_file(
            &vault,
            &undelivered.id,
            &undelivered.revision,
            "undelivered.md",
            "never-created.md",
            &unused
        ),
        FileMoveOutcome::Refused
    );
    assert!(!vault_path.join("never-created.md").exists());
    assert_eq!(
        fs::read(vault_path.join("undelivered.md")).unwrap(),
        b"draft"
    );
    let initial = fs::metadata(vault_path.join("one.mdx")).unwrap();
    let op = &operation(&doc.id, 3);
    let FileMoveOutcome::Confirmed { revision } = store.move_vault_file(
        &vault,
        &doc.id,
        &doc.revision,
        "one.mdx",
        "folder/next.mdx",
        op,
    ) else {
        panic!("move was not confirmed")
    };
    let other_vault = Vault::select_authorized(&vault_path).unwrap();
    let observation = native_documents::inspect_pending_vault_file_move(&other_vault, op).unwrap();
    assert!(
        native_documents::acknowledge_pending_vault_file_move(
            &other_vault,
            op,
            observation.observation_id.as_deref().unwrap()
        )
        .is_err(),
        "another editor cannot retire a lost terminal reply"
    );
    assert!(
        matches!(store.inspect_vault_file_move(&vault,&doc.id,&doc.revision,"one.mdx","folder/next.mdx",op),FileMoveOutcome::Confirmed{revision: seen} if seen==revision)
    );
    assert!(!vault_path.join("one.mdx").exists());
    let target = vault_path.join("folder/next.mdx");
    let moved = fs::metadata(&target).unwrap();
    assert_eq!(
        (moved.ino(), moved.permissions().mode()),
        (initial.ino(), initial.permissions().mode())
    );
    assert_eq!(fs::read(&target).unwrap(), bytes.as_bytes());
    // Model a death after the real rename but before the sequenced receipt promotion.
    // The content-bound inode and immutable subject hashes are identical in both phases.
    let coordination = dir.join("private/file-moves-v1");
    let done = fs::read_dir(&coordination)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let held = done.with_extension("held");
    fs::rename(&done, &held).unwrap();
    assert!(matches!(
        store.inspect_vault_file_move(
            &vault,
            &doc.id,
            &doc.revision,
            "one.mdx",
            "folder/next.mdx",
            op
        ),
        FileMoveOutcome::Uncertain
    ));
    for pending in [pending_source, pending_dest] {
        assert!(second
            .commit_save_as(pending, "should not be saved")
            .is_err());
    }
    assert!(second.observe(&old_grant.id, &old_grant.revision).is_err());
    assert!(second
        .save(&old_grant.id, &old_grant.revision, "blocked")
        .is_err());
    assert!(store.save(&doc.id, &revision, "blocked").is_err());
    {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "file_move_fresh_process_checks_persistent_subjects",
                "--skip",
                "pn-file-move-child-stdin",
                "--nocapture",
            ])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(dir.as_os_str().as_encoded_bytes())
            .unwrap();
        assert!(child.wait().unwrap().success());
    }
    assert_eq!(fs::read(&target).unwrap(), bytes.as_bytes());
    assert_eq!(
        fs::read(vault_path.join("unrelated.md")).unwrap(),
        b"unrelated edit"
    );
    let archived = fs::read(&held).unwrap();
    fs::write(&held, b"truncated").unwrap();
    assert!(native_documents::pending_vault_file_moves(&vault).is_err());
    assert!(store.save(&doc.id, &revision, "blocked").is_err());
    assert!(
        store
            .save(
                &occupant.id,
                &occupant.revision,
                "unrelated during payload failure"
            )
            .unwrap()
            .durable
    );
    fs::write(&held, archived).unwrap();
    fs::rename(&held, &done).unwrap();
    assert!(matches!(
        store.inspect_vault_file_move(
            &vault,
            &doc.id,
            &doc.revision,
            "one.mdx",
            "folder/next.mdx",
            op
        ),
        FileMoveOutcome::Confirmed { .. }
    ));
    store
        .acknowledge_vault_file_move(
            &vault,
            &doc.id,
            &doc.revision,
            "one.mdx",
            "folder/next.mdx",
            op,
        )
        .unwrap();
    store
        .acknowledge_vault_file_move(
            &vault,
            &doc.id,
            &doc.revision,
            "one.mdx",
            "folder/next.mdx",
            op,
        )
        .unwrap();
    assert_eq!(fs::read_dir(&coordination).unwrap().count(), 0);
    assert!(store.save(&doc.id, &doc.revision, "stale").is_err());
    assert!(
        store
            .save(&doc.id, &revision, "undo result")
            .unwrap()
            .durable
    );
    assert_eq!(fs::read(&target).unwrap(), b"undo result");
    assert!(!vault_path.join("one.mdx").exists());
    assert!(
        store
            .release_file_move_for_recovery(
                &vault,
                &doc.id,
                &doc.revision,
                "one.mdx",
                "folder/next.mdx",
                op
            )
            .is_err(),
        "an old acknowledgement cannot close a grant that has since saved more writing"
    );
    let retained = store
        .create_vault(&vault, "retained.md", "retained")
        .unwrap();
    let next = operation(&retained.id, 1);
    assert!(matches!(
        store.move_vault_file(
            &vault,
            &retained.id,
            &retained.revision,
            "retained.md",
            "folder/held.md",
            &next
        ),
        FileMoveOutcome::Confirmed { .. }
    ));
    let done = fs::read_dir(&coordination)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let held = done.with_extension("held");
    fs::rename(&done, &held).unwrap();
    let wrong = Vault::select_authorized(&vault_path).unwrap();
    assert!(store
        .release_file_move_for_recovery(
            &wrong,
            &retained.id,
            &retained.revision,
            "retained.md",
            "folder/held.md",
            &next
        )
        .is_err());
    assert!(store
        .release_file_move_for_recovery(
            &vault,
            &retained.id,
            &retained.revision,
            "wrong.md",
            "folder/held.md",
            &next
        )
        .is_err());
    for _ in 0..2 {
        store
            .release_file_move_for_recovery(
                &vault,
                &retained.id,
                &retained.revision,
                "retained.md",
                "folder/held.md",
                &next,
            )
            .unwrap();
        assert!(held.exists());
    }
    assert!(store
        .save(&retained.id, &retained.revision, "retired grant")
        .is_err());
    let row = native_documents::inspect_pending_vault_file_move(&vault, &next).unwrap();
    assert_eq!((row.source, row.destination), ("absent", "matches"));
    native_documents::acknowledge_pending_vault_file_move(
        &vault,
        &next,
        row.observation_id.as_deref().unwrap(),
    )
    .unwrap();
    assert_eq!(fs::read_dir(&coordination).unwrap().count(), 0);
    assert_eq!(
        fs::read(vault_path.join("folder/held.md")).unwrap(),
        b"retained"
    );
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn file_move_fresh_process_checks_persistent_subjects() {
    use std::{io::Read, os::unix::ffi::OsStringExt};
    // The parent dispatches this single exact test with an owned stdin pipe.
    if !std::env::args().any(|arg| arg == "pn-file-move-child-stdin") {
        return;
    }
    let mut path = vec![];
    std::io::stdin().read_to_end(&mut path).unwrap();
    let dir = std::path::PathBuf::from(std::ffi::OsString::from_vec(path));
    configure_file_moves(&dir.join("private")).unwrap();
    let vault = Vault::select_authorized(&dir.join("vault")).unwrap();
    let mut store = Store::default();
    fs::hard_link(
        dir.join("vault/folder/next.mdx"),
        dir.join("vault/alias.md"),
    )
    .unwrap();
    for path in ["one.mdx", "folder/next.mdx", "alias.md"] {
        assert!(store.open_vault(&vault, &[path.into()]).is_err());
        assert!(store.create_vault(&vault, path, "blocked").is_err());
    }
    assert!(!matches!(
        vault.conflict_copy(
            1,
            "one.mdx",
            "blocked",
            native_documents::CopyAction::Publish
        ),
        native_documents::CopyOutcome::Created { .. }
    ));
    let healthy = store
        .create_vault(&vault, "unrelated.md", "initial")
        .unwrap();
    store
        .save(&healthy.id, &healthy.revision, "unrelated edit")
        .unwrap();
    fs::remove_file(dir.join("vault/alias.md")).unwrap();
    let rows = native_documents::pending_vault_file_moves(&vault).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (rows[0].status, rows[0].source, rows[0].destination),
        ("uncertain", "absent", "matches")
    );
}
