#![cfg(target_os = "linux")]

use native_documents::{
    relocation_intent::{
        begin_note_trash_residue, configure_file_moves, inspect_note_trash, inspect_restored_file,
        observe_restored_note, observe_trashed_note, open_restored_file,
        pending_note_trash_restores, pending_trashed_notes, pending_vault_file_moves,
        place_prepared_note_trash, prepare_note_trash, read_reviewed_restore,
        record_reviewed_restore, restore_trashed_note, FileMoveOutcome, NoteTrashOutcome,
        NoteTrashPlacement,
    },
    Store, Vault,
};
use std::{
    fs,
    io::{Read, Write},
    os::unix::fs::{symlink, MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::OnceLock,
};

fn initialize_coordination() -> &'static Path {
    static CONFIGURED: OnceLock<PathBuf> = OnceLock::new();
    CONFIGURED.get_or_init(|| {
        let root = std::env::temp_dir().join(format!(
            "pn-note-trash-coordination-{}",
            native_documents::new_vault_session_token().unwrap()
        ));
        fs::create_dir(&root).unwrap();
        let private = root.join("private");
        configure_file_moves(&private).unwrap();
        private
    })
}

#[test]
fn restores_original_path_at_capacity_without_a_second_legacy_claim() {
    const CHILD: &str = "pn-trash-at-capacity-stdin";
    const ORIGINAL: &str = "origin/original.md";
    const ALTERNATE: &str = "sub/alternate.md";
    const TRASH: &str = "00000000000000000000000000000031";
    const RESTORE: &str = "00000000000000000000000000000032";
    const SOURCE: &str = "\u{feff}# Trashed note\r\n";

    if std::env::args().any(|arg| arg == CHILD) {
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).unwrap();
        let root = Path::new(&input);
        let root_path = root.join("vault");
        let private = root.join("coordinator");
        fs::create_dir_all(root_path.join("sub")).unwrap();
        fs::create_dir(root_path.join("origin")).unwrap();
        let original = root_path.join(ORIGINAL);
        let alternate = root_path.join(ALTERNATE);
        fs::write(&original, SOURCE).unwrap();
        fs::set_permissions(&original, fs::Permissions::from_mode(0o640)).unwrap();
        let inode = fs::metadata(&original).unwrap().ino();
        configure_file_moves(&private).unwrap();
        let vault = Vault::select_authorized(&root_path).unwrap();
        let mut old = Store::default();
        let stale = old
            .open_vault(&vault, &[ORIGINAL.into()])
            .unwrap()
            .remove(0);
        let pending = old.prepare_save_as(&original).unwrap();
        let pending_after_new_writes = old.prepare_save_as(&original).unwrap();

        let mut store = Store::default();
        let note = store
            .open_vault(&vault, &[ORIGINAL.into()])
            .unwrap()
            .remove(0);
        prepare_note_trash(&store, &vault, &note.id, &note.revision, TRASH).unwrap();
        assert_eq!(
            place_prepared_note_trash(&store, &vault, &note.id, &note.revision, TRASH),
            NoteTrashOutcome::Placed
        );
        for i in 1..64 {
            let source = format!("unrelated-{i}.md");
            let destination = format!("moved-{i}.md");
            fs::write(root_path.join(&source), format!("Unrelated source {i}\n")).unwrap();
            let mut unrelated = Store::default();
            let row = unrelated
                .open_vault(&vault, std::slice::from_ref(&source))
                .unwrap()
                .remove(0);
            let operation = format!("{}0000000000000001", &row.id[..16]);
            assert!(matches!(
                unrelated.move_vault_file(
                    &vault,
                    &row.id,
                    &row.revision,
                    &source,
                    &destination,
                    &operation
                ),
                FileMoveOutcome::Confirmed { .. }
            ));
        }
        let catalog = || fs::read_dir(private.join("file-moves-v1")).unwrap().count();
        assert_eq!(catalog(), 64);
        let move_inventory = pending_vault_file_moves(&vault).unwrap();
        assert_eq!(move_inventory.len(), 63);
        let parked = observe_trashed_note(&vault, TRASH).unwrap().unwrap();
        assert_eq!(
            restore_trashed_note(&vault, TRASH, &parked.revision, ALTERNATE, RESTORE),
            NoteTrashOutcome::Refused
        );
        assert!(pending_note_trash_restores(&vault).unwrap().is_empty());
        assert!(!alternate.exists());
        fs::rename(root_path.join("origin"), root_path.join("original-parent")).unwrap();
        fs::create_dir(root_path.join("origin")).unwrap();
        assert_eq!(
            restore_trashed_note(&vault, TRASH, &parked.revision, ORIGINAL, RESTORE),
            NoteTrashOutcome::Refused
        );
        assert!(!original.exists());
        assert!(pending_note_trash_restores(&vault).unwrap().is_empty());
        fs::rename(
            root_path.join("origin"),
            root_path.join("replacement-parent"),
        )
        .unwrap();
        fs::rename(root_path.join("original-parent"), root_path.join("origin")).unwrap();
        assert_eq!(
            restore_trashed_note(&vault, TRASH, &parked.revision, ORIGINAL, RESTORE),
            NoteTrashOutcome::Placed
        );
        assert_eq!(catalog(), 64);
        let reopened = Vault::select_authorized(&root_path).unwrap();
        assert_eq!(pending_vault_file_moves(&reopened).unwrap(), move_inventory);
        let pending_restores = pending_note_trash_restores(&reopened).unwrap();
        assert_eq!(pending_restores.len(), 1);
        assert_eq!(pending_restores[0].destination_path, ORIGINAL);
        let reviewed = observe_restored_note(&reopened, RESTORE).unwrap().unwrap();
        record_reviewed_restore(&reopened, &reviewed).unwrap();
        assert_eq!(
            read_reviewed_restore(&reopened, RESTORE).unwrap(),
            Some(reviewed)
        );
        assert!(old.save(&stale.id, &stale.revision, "Stale grant").is_err());
        assert!(old.commit_save_as(pending, "Stale Save As").is_err());
        assert_eq!(fs::metadata(&original).unwrap().ino(), inode);
        assert_eq!(fs::read(&original).unwrap(), SOURCE.as_bytes());
        assert!(!alternate.exists());
        let observed = inspect_restored_file(&reopened, RESTORE).unwrap();
        let mut editor = open_restored_file(&reopened, RESTORE, &observed).unwrap();
        let first = editor
            .save(&reopened, &observed.revision, "\u{feff}First\r\n")
            .unwrap();
        let second = editor
            .save(&reopened, &first.revision, "\u{feff}Second\r\n")
            .unwrap();
        assert!(first.durable && second.durable);
        let different_authorization = Vault::select_authorized(&root_path).unwrap();
        assert!(editor
            .save(&different_authorization, &second.revision, "Wrong scope")
            .is_err());
        assert_eq!(fs::read_to_string(&original).unwrap(), "\u{feff}Second\r\n");
        assert_eq!(fs::metadata(&original).unwrap().mode() & 0o777, 0o640);
        assert!(old.save(&stale.id, &stale.revision, "Stale grant").is_err());
        assert!(old
            .commit_save_as(pending_after_new_writes, "Stale Save As")
            .is_err());
        let replacement = root_path.join("external.md");
        fs::copy(&original, &replacement).unwrap();
        fs::rename(&replacement, &original).unwrap();
        assert!(editor
            .save(&reopened, &second.revision, "Stale editor")
            .is_err());
        assert_eq!(fs::read_to_string(&original).unwrap(), "\u{feff}Second\r\n");
        let renewed = Vault::select_authorized(&root_path).unwrap();
        let current = inspect_restored_file(&renewed, RESTORE).unwrap();
        let mut editor = open_restored_file(&renewed, RESTORE, &current).unwrap();
        assert!(
            editor
                .save(&renewed, &current.revision, "Explicitly opened\r\n")
                .unwrap()
                .durable
        );
        assert_eq!(
            fs::read_to_string(&original).unwrap(),
            "Explicitly opened\r\n"
        );
        return;
    }

    let root = std::env::temp_dir().join(format!(
        "pn-note-trash-at-capacity-{}",
        native_documents::new_vault_session_token().unwrap()
    ));
    fs::create_dir(&root).unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "restores_original_path_at_capacity_without_a_second_legacy_claim",
            CHILD,
        ])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    write!(child.stdin.take().unwrap(), "{}", root.display()).unwrap();
    assert!(child.wait().unwrap().success());
}

#[test]
fn trash_is_recoverable_after_the_dispatching_process_exits() {
    const ID: &str = "00000000000000000000000000000004";
    const RESTORE: &str = "00000000000000000000000000000005";
    const PATH: &str = "note.md";
    const SOURCE: &str = "\u{feff}# Process exit\r\n";
    if std::env::args().any(|arg| arg == "pn-trash-child-stdin") {
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).unwrap();
        let (private, root) = input.split_once('\n').unwrap();
        configure_file_moves(Path::new(private)).unwrap();
        let vault = Vault::select_authorized(Path::new(root)).unwrap();
        let mut store = Store::default();
        let note = store.open_vault(&vault, &[PATH.into()]).unwrap().remove(0);
        prepare_note_trash(&store, &vault, &note.id, &note.revision, ID).unwrap();
        assert_eq!(
            place_prepared_note_trash(&store, &vault, &note.id, &note.revision, ID),
            NoteTrashOutcome::Placed
        );
        std::process::exit(73);
    }

    let private = initialize_coordination();
    let root = std::env::temp_dir().join(format!(
        "pn-note-trash-exit-{}",
        native_documents::new_vault_session_token().unwrap()
    ));
    fs::create_dir(&root).unwrap();
    fs::write(root.join(PATH), SOURCE).unwrap();
    fs::write(root.join("other.md"), "# Disjoint\n").unwrap();
    let before_trash = Vault::select_authorized(&root).unwrap();
    let mut old = Store::default();
    let mut opened = old
        .open_vault(&before_trash, &[PATH.into(), "other.md".into()])
        .unwrap();
    let original = opened.remove(0);
    let unrelated = opened.remove(0);
    let staged_save_as = old.prepare_save_as(&root.join(PATH)).unwrap();

    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "trash_is_recoverable_after_the_dispatching_process_exits",
            "pn-trash-child-stdin",
        ])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    writeln!(input, "{}", private.display()).unwrap();
    write!(input, "{}", root.display()).unwrap();
    drop(input);
    assert_eq!(child.wait().unwrap().code(), Some(73));
    assert!(!root.join(PATH).exists());
    let reopened = Vault::select_authorized(&root).unwrap();
    let observations = pending_trashed_notes(&reopened).unwrap();
    assert_eq!(observations.len(), 1);
    assert_eq!(observations[0].operation_id, ID);
    assert_eq!(observations[0].placement, NoteTrashPlacement::InTrash);
    assert_eq!(
        restore_trashed_note(
            &reopened,
            ID,
            observations[0].revision.as_deref().unwrap(),
            PATH,
            RESTORE
        ),
        NoteTrashOutcome::Placed
    );
    let observed = observe_restored_note(&reopened, RESTORE).unwrap().unwrap();
    record_reviewed_restore(&reopened, &observed).unwrap();
    assert_eq!(
        read_reviewed_restore(&reopened, RESTORE).unwrap(),
        Some(observed)
    );
    assert!(old
        .save(&original.id, &original.revision, "stale writer")
        .is_err());
    assert!(old
        .commit_save_as(staged_save_as, "stale replacement")
        .is_err());
    assert!(
        old.save(&unrelated.id, &unrelated.revision, "# Continued editing\n")
            .unwrap()
            .durable
    );
    assert_eq!(fs::read(root.join(PATH)).unwrap(), SOURCE.as_bytes());
    assert_eq!(
        fs::read(root.join("other.md")).unwrap(),
        b"# Continued editing\n"
    );
}

#[test]
fn private_trash_preparation_preserves_the_note_and_requires_fresh_scope() {
    initialize_coordination();
    let scratch = std::env::temp_dir().join(format!(
        "pn-note-trash-{}",
        native_documents::new_vault_session_token().unwrap()
    ));
    fs::create_dir(&scratch).unwrap();
    let root = scratch.join("vault");
    fs::create_dir_all(root.join("notes")).unwrap();
    let path = "notes/keep.mdx";
    let raw = "\u{feff}# Note\r\n";
    fs::write(root.join(path), raw).unwrap();
    fs::set_permissions(root.join(path), fs::Permissions::from_mode(0o640)).unwrap();
    let inode = fs::metadata(root.join(path)).unwrap().ino();
    let id = "00000000000000000000000000000001";
    let vault = Vault::select_authorized(&root).unwrap();
    assert!(inspect_note_trash(&vault, id).unwrap().is_none());
    assert!(begin_note_trash_residue(&vault).unwrap().is_none());
    assert!(!root.join(".programmable-notes").exists());
    let mut store = Store::default();
    let note = store
        .open_vault(&vault, &[path.to_owned()])
        .unwrap()
        .remove(0);
    assert!(prepare_note_trash(&store, &vault, &note.id, "stale", id).is_err());
    assert!(!root.join(".programmable-notes").exists());
    let prepared = prepare_note_trash(&store, &vault, &note.id, &note.revision, id).unwrap();
    assert_eq!(prepared.original_path, path);
    assert_eq!(prepared.operation_id, id);
    assert_eq!(fs::read(root.join(path)).unwrap(), raw.as_bytes());
    assert_eq!(fs::metadata(root.join(path)).unwrap().ino(), inode);
    let trash = root.join(".programmable-notes/trash-v1");
    let incomplete_id = "00000000000000000000000000000006";
    fs::create_dir(trash.join(incomplete_id)).unwrap();
    fs::set_permissions(trash.join(incomplete_id), fs::Permissions::from_mode(0o700)).unwrap();
    for i in 0..64 {
        fs::create_dir(trash.join(format!("unrecognized-{i}"))).unwrap();
    }
    let mut discovery = begin_note_trash_residue(&vault).unwrap().unwrap();
    let first = discovery.advance(&vault).unwrap();
    assert!(!first.complete);
    let second = discovery.advance(&vault).unwrap();
    assert!(second.complete);
    let residues = [first.entries, second.entries].concat();
    assert_eq!(residues.len(), 2);
    assert_eq!(
        residues
            .iter()
            .find(|row| row.operation_id == id)
            .unwrap()
            .original_path
            .as_deref(),
        Some(path)
    );
    assert_eq!(
        residues
            .iter()
            .find(|row| row.operation_id == incomplete_id)
            .unwrap()
            .original_path,
        None
    );
    assert!(prepare_note_trash(&store, &vault, &note.id, &note.revision, id).is_err());
    assert!(inspect_note_trash(&vault, "../outside").is_err());
    assert!(store
        .open_vault(
            &vault,
            &[format!(".programmable-notes/trash-v1/{id}/note.mdx")],
        )
        .is_err());
    drop(vault);
    let moved = scratch.join("moved");
    fs::rename(&root, &moved).unwrap();
    let reopened = Vault::select_authorized(&moved).unwrap();
    assert_eq!(inspect_note_trash(&reopened, id).unwrap(), Some(prepared));
    assert_eq!(
        fs::metadata(moved.join(path)).unwrap().mode() & 0o777,
        0o640
    );

    let scope = moved.join(".programmable-notes/trash-v1");
    let slot = scope.join(id);
    let retained = scope.join("retained-test-slot");
    fs::rename(&slot, &retained).unwrap();
    fs::create_dir(&slot).unwrap();
    fs::set_permissions(&slot, fs::Permissions::from_mode(0o700)).unwrap();
    fs::copy(retained.join("intent.json"), slot.join("intent.json")).unwrap();
    assert!(inspect_note_trash(&reopened, id).is_err());
    assert_eq!(fs::read(moved.join(path)).unwrap(), raw.as_bytes());
    assert!(retained.join("intent.json").exists());

    fs::create_dir(&root).unwrap();
    assert!(
        inspect_note_trash(&Vault::select_authorized(&root).unwrap(), id)
            .unwrap()
            .is_none()
    );
    let outsider = scratch.join("unselected");
    fs::create_dir(&outsider).unwrap();
    fs::set_permissions(&outsider, fs::Permissions::from_mode(0o700)).unwrap();
    symlink(&outsider, root.join(".programmable-notes")).unwrap();
    fs::write(root.join("new.md"), "visible").unwrap();
    let replaced = Vault::select_authorized(&root).unwrap();
    let second = store
        .open_vault(&replaced, &["new.md".into()])
        .unwrap()
        .remove(0);
    assert!(prepare_note_trash(&store, &replaced, &second.id, &second.revision, id).is_err());
    assert_eq!(fs::read_dir(outsider).unwrap().count(), 0);
    assert_eq!(fs::read(root.join("new.md")).unwrap(), b"visible");
}

#[test]
fn placed_trash_protects_the_real_note_and_retains_late_external_writes() {
    initialize_coordination();
    let scratch = std::env::temp_dir().join(format!(
        "pn-note-trash-placement-{}",
        native_documents::new_vault_session_token().unwrap()
    ));
    let root = scratch.join("vault");
    fs::create_dir_all(root.join("notes")).unwrap();
    let path = "notes/keep.mdx";
    let original = root.join(path);
    let raw = "\u{feff}# Move\r\n";
    fs::write(&original, raw).unwrap();
    fs::set_permissions(&original, fs::Permissions::from_mode(0o640)).unwrap();
    let inode = fs::metadata(&original).unwrap().ino();
    let mut external = fs::OpenOptions::new().append(true).open(&original).unwrap();
    let vault = Vault::select_authorized(&root).unwrap();
    let mut store = Store::default();
    let note = store
        .open_vault(&vault, &[path.to_owned()])
        .unwrap()
        .remove(0);
    let id = "00000000000000000000000000000002";
    prepare_note_trash(&store, &vault, &note.id, &note.revision, id).unwrap();
    assert_eq!(
        place_prepared_note_trash(&store, &vault, &note.id, "stale", id),
        NoteTrashOutcome::Refused
    );
    assert!(original.exists());
    assert_eq!(
        place_prepared_note_trash(&store, &vault, &note.id, &note.revision, id),
        NoteTrashOutcome::Placed
    );
    assert!(!original.exists());
    let payload = root.join(format!(".programmable-notes/trash-v1/{id}/keep.mdx"));
    assert_eq!(fs::read_to_string(&payload).unwrap(), raw);
    assert_eq!(fs::metadata(&payload).unwrap().ino(), inode);
    assert_eq!(fs::metadata(&payload).unwrap().mode() & 0o777, 0o640);
    external.write_all(b"Late writer\r\n").unwrap();
    external.sync_all().unwrap();
    assert_eq!(
        fs::read_to_string(&payload).unwrap(),
        format!("{raw}Late writer\r\n")
    );
    assert_eq!(
        place_prepared_note_trash(&store, &vault, &note.id, &note.revision, id),
        NoteTrashOutcome::Uncertain
    );
    assert!(store
        .save(&note.id, &note.revision, "unsafe replay")
        .is_err());
    let reopened = Vault::select_authorized(&root).unwrap();
    assert!(inspect_note_trash(&reopened, id).unwrap().is_some());
    assert!(pending_vault_file_moves(&reopened).unwrap().is_empty());
    store.close(&note.id).unwrap();
    drop(store);
    drop(vault);
    let first_observation = observe_trashed_note(&reopened, id).unwrap().unwrap();
    external.write_all(b"Another edit\r\n").unwrap();
    external.sync_all().unwrap();
    let restore_id = "00000000000000000000000000000003";
    let alternate = "notes/Restored.mdx";
    assert_eq!(
        restore_trashed_note(
            &reopened,
            id,
            &first_observation.revision,
            alternate,
            restore_id
        ),
        NoteTrashOutcome::Refused
    );
    assert!(!root.join(alternate).exists());
    let latest = observe_trashed_note(&reopened, id).unwrap().unwrap();
    assert_ne!(latest.revision, first_observation.revision);
    let rows = pending_trashed_notes(&reopened).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].operation_id, id);
    assert_eq!(rows[0].original_path, path);
    assert_eq!(rows[0].placement, NoteTrashPlacement::InTrash);
    assert_eq!(rows[0].revision.as_deref(), Some(latest.revision.as_str()));
    fs::rename(root.join("notes"), root.join("retained-notes")).unwrap();
    assert_eq!(
        restore_trashed_note(&reopened, id, &latest.revision, path, restore_id),
        NoteTrashOutcome::Refused
    );
    assert!(!root.join("notes").exists());
    assert_eq!(pending_trashed_notes(&reopened).unwrap(), rows);
    fs::rename(root.join("retained-notes"), root.join("notes")).unwrap();
    fs::write(&original, "Independent occupant\r\n").unwrap();
    assert_eq!(
        restore_trashed_note(&reopened, id, &latest.revision, path, restore_id),
        NoteTrashOutcome::Refused
    );
    assert!(payload.exists());
    assert!(pending_note_trash_restores(&reopened).unwrap().is_empty());
    assert_eq!(
        restore_trashed_note(&reopened, id, &latest.revision, alternate, restore_id),
        NoteTrashOutcome::Placed
    );
    let restored = root.join(alternate);
    assert_eq!(
        fs::read_to_string(&restored).unwrap(),
        format!("{raw}Late writer\r\nAnother edit\r\n")
    );
    assert_eq!(fs::metadata(&restored).unwrap().ino(), inode);
    assert_eq!(fs::metadata(&restored).unwrap().mode() & 0o777, 0o640);
    assert_eq!(
        fs::read_to_string(original).unwrap(),
        "Independent occupant\r\n"
    );
    assert!(!payload.exists());
    assert!(inspect_note_trash(&reopened, id).unwrap().is_some());
    let rows = pending_trashed_notes(&reopened).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].placement, NoteTrashPlacement::PayloadAbsent);
    assert_eq!(rows[0].revision, None);
    let inspected_restores = pending_note_trash_restores(&reopened).unwrap();
    assert_eq!(inspected_restores.len(), 1);
    assert_eq!(inspected_restores[0].operation_id, restore_id);
    assert_eq!(inspected_restores[0].trash_id, id);
    assert_eq!(inspected_restores[0].destination_path, alternate);
    assert_eq!(inspected_restores[0].source, "absent");
    assert_eq!(inspected_restores[0].destination, "matches");
    assert_eq!(
        restore_trashed_note(&reopened, id, &latest.revision, alternate, restore_id),
        NoteTrashOutcome::Uncertain
    );
    assert!(pending_vault_file_moves(&reopened).unwrap().is_empty());

    let observation = observe_restored_note(&reopened, restore_id)
        .unwrap()
        .unwrap();
    assert_eq!(observation.operation_id, restore_id);
    assert_eq!(observation.trash_id, id);
    assert_eq!(observation.destination_path, alternate);
    assert!(inspect_restored_file(&reopened, restore_id).is_err());
    assert!(Store::default()
        .open_vault(&reopened, &[alternate.into()])
        .is_err());
    external.write_all(b"Late write after restore\r\n").unwrap();
    external.sync_all().unwrap();
    let revised = observe_restored_note(&reopened, restore_id)
        .unwrap()
        .unwrap();
    assert_ne!(revised.revision, observation.revision);
    assert_eq!(revised.destination_path, observation.destination_path);
    assert_eq!(fs::metadata(&restored).unwrap().ino(), inode);
    assert!(fs::read_to_string(&restored)
        .unwrap()
        .ends_with("Late write after restore\r\n"));

    let review = payload.parent().unwrap().join("restore-review.json");
    assert!(record_reviewed_restore(&reopened, &observation).is_err());
    assert!(!review.exists());
    record_reviewed_restore(&reopened, &revised).unwrap();
    let recorded = fs::read(&review).unwrap();
    assert_eq!(fs::metadata(&review).unwrap().mode() & 0o777, 0o600);
    record_reviewed_restore(&reopened, &revised).unwrap();
    assert_eq!(fs::read(&review).unwrap(), recorded);
    let retained_review = review.with_file_name("retained-restore-review.json");
    fs::rename(&review, &retained_review).unwrap();
    fs::copy(&retained_review, &review).unwrap();
    assert!(record_reviewed_restore(&reopened, &revised).is_err());
    assert_eq!(fs::read(&review).unwrap(), recorded);
    assert!(Store::default()
        .open_vault(&reopened, &[alternate.into()])
        .is_err());

    fs::rename(&review, review.with_file_name("copied-restore-review.json")).unwrap();
    fs::rename(&retained_review, &review).unwrap();
    external.write_all(b"Late write after review\r\n").unwrap();
    external.sync_all().unwrap();
    drop(external);
    let newer = observe_restored_note(&reopened, restore_id)
        .unwrap()
        .unwrap();
    assert_ne!(newer.revision, revised.revision);
    assert_eq!(
        read_reviewed_restore(&reopened, restore_id).unwrap(),
        Some(revised)
    );
    assert!(record_reviewed_restore(&reopened, &newer).is_err());
    assert_eq!(fs::read(&review).unwrap(), recorded);
    assert!(fs::read_to_string(&restored)
        .unwrap()
        .ends_with("Late write after review\r\n"));
    let restored_file = inspect_restored_file(&reopened, restore_id).unwrap();
    assert_eq!(restored_file.destination_path, alternate);
    assert_eq!(
        restored_file.source.as_bytes(),
        fs::read(&restored).unwrap()
    );

    let foreign = Vault::select_authorized(&scratch).unwrap();
    assert!(inspect_restored_file(&foreign, restore_id).is_err());
    assert!(observe_restored_note(&foreign, restore_id).is_err());
    assert!(read_reviewed_restore(&foreign, restore_id).is_err());
    let retained = root.join("notes/retained-original.mdx");
    fs::rename(&restored, &retained).unwrap();
    fs::copy(&retained, &restored).unwrap();
    assert!(observe_restored_note(&reopened, restore_id).is_err());
    let replacement = inspect_restored_file(&reopened, restore_id).unwrap();
    assert_eq!(replacement.source, restored_file.source);
    assert_ne!(replacement.revision, restored_file.revision);

    let retired_parent = root.join("retired-parent");
    fs::rename(root.join("notes"), &retired_parent).unwrap();
    fs::create_dir(root.join("notes")).unwrap();
    fs::rename(retired_parent.join("retained-original.mdx"), &restored).unwrap();
    assert_eq!(fs::metadata(&restored).unwrap().ino(), inode);
    assert!(observe_restored_note(&reopened, restore_id).is_err());
    assert!(inspect_restored_file(&reopened, restore_id).is_err());
}
