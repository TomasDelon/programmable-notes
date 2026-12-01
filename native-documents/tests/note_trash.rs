#![cfg(target_os = "linux")]

use native_documents::{
    relocation_intent::{
        begin_note_trash_residue, configure_file_moves, inspect_note_trash, observe_trashed_note,
        pending_note_trash_restores, pending_trashed_notes, pending_vault_file_moves,
        place_prepared_note_trash, prepare_note_trash, restore_trashed_note, NoteTrashOutcome,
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
    assert_eq!(fs::read(root.join(PATH)).unwrap(), SOURCE.as_bytes());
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
    drop(external);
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
}
