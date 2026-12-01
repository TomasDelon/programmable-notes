use super::*;
use crate::{Store, Vault};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};

const TEST: &str =
    "relocation_intent::folder_claim_tests::held_folder_claim_blocks_preopened_descendants";

#[test]
fn held_folder_claim_blocks_preopened_descendants() {
    if std::env::args().any(|arg| arg == "pn-folder-claim-child-stdin") {
        let mut path = String::new();
        std::io::stdin().read_to_string(&mut path).unwrap();
        let (role, path) = path.split_once('\n').unwrap();
        let scratch = Path::new(path);
        match role {
            "writer" => exercise(scratch),
            "mover" => hold_and_move(scratch),
            "publisher" => exercise_normal_placement(scratch),
            "collision" => exercise_late_collision(scratch),
            "crash" => interrupt_placement(scratch),
            "recover" => inspect_interrupted_placement(scratch),
            _ => panic!("Unknown test role"),
        }
        return;
    }
    let scratch =
        std::env::temp_dir().join(format!("pn-folder-claim-{}", crate::random_id().unwrap()));
    std::fs::create_dir(&scratch).unwrap();
    run_role("writer", &scratch);
}
fn run_role(role: &str, scratch: &Path) {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            TEST,
            "--nocapture",
            "pn-folder-claim-child-stdin",
        ])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    writeln!(input, "{role}").unwrap();
    input
        .write_all(scratch.as_os_str().as_encoded_bytes())
        .unwrap();
    drop(input);
    assert_eq!(
        child.wait().unwrap().code(),
        Some(if role == "crash" { 73 } else { 0 }),
        "Scoped child failed: {}",
        scratch.display()
    );
}

fn exercise(scratch: &Path) {
    configure_file_moves(&scratch.join("private")).unwrap();
    let root = scratch.join("vault");
    std::fs::create_dir_all(root.join("source/nested")).unwrap();
    std::fs::create_dir_all(root.join("replacement/nested")).unwrap();
    let vault = Vault::select_authorized(&root).unwrap();

    let mut writer = Store::default();
    let source = writer
        .create_vault(&vault, "source/nested/note.md", "original")
        .unwrap();
    let pending = writer
        .prepare_save_as(&root.join("source/nested/new.md"))
        .unwrap();
    let foreign = writer
        .create_vault(&vault, "replacement/nested/note.md", "external tree")
        .unwrap();
    let unrelated = writer
        .create_vault(&vault, "unrelated.md", "unrelated")
        .unwrap();
    let operation = format!("{}0000000000000001", &unrelated.id[..16]);
    std::fs::write(scratch.join("operation"), &operation).unwrap();
    let saved = writer
        .save(&source.id, &source.revision, "saved before claim")
        .unwrap();

    run_role("mover", scratch);

    assert_eq!(
        writer.move_vault_file(
            &vault,
            &unrelated.id,
            &unrelated.revision,
            "unrelated.md",
            "unrelated-moved.md",
            &operation
        ),
        FileMoveOutcome::Uncertain
    );
    assert!(root.join("unrelated.md").exists());
    assert!(!root.join("unrelated-moved.md").exists());
    assert!(writer
        .save(&source.id, &saved.revision, "unsafe original write")
        .is_err());
    assert!(writer.commit_save_as(pending, "unsafe new").is_err());
    assert!(writer
        .save(&foreign.id, &foreign.revision, "unsafe foreign write")
        .is_err());
    writer
        .save(&unrelated.id, &unrelated.revision, "independent write")
        .unwrap();
    assert!(!root.join("retained/nested/new.md").exists());
    assert_eq!(
        std::fs::read_to_string(root.join("retained/nested/note.md")).unwrap(),
        "saved before claim"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("destination/nested/note.md")).unwrap(),
        "external tree"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("unrelated.md")).unwrap(),
        "independent write"
    );
    let copied = scratch.join("foreign-private");
    std::fs::create_dir(&copied).unwrap();
    let receipt = format!("{operation}{}", folder_claim::SUFFIX);
    std::fs::copy(
        scratch.join("private/file-moves-v1").join(&receipt),
        copied.join(&receipt),
    )
    .unwrap();
    let original = std::fs::File::open(scratch.join("private/file-moves-v1")).unwrap();
    let claim = folder_claim::FolderClaim::load(&original, &receipt).unwrap();
    let fresh = Vault::select_authorized(&root).unwrap();
    assert_eq!(
        claim.inspect(&fresh).unwrap(),
        (
            folder_claim::Placement::Absent,
            folder_claim::Placement::Different
        )
    );
    run_role("publisher", scratch);
    run_role("collision", scratch);
    exercise_restart(scratch);
    let replacement = Vault::select_authorized(&copied).unwrap();
    assert!(claim.inspect(&replacement).is_err());
    assert_eq!(
        std::fs::read_to_string(root.join("retained/nested/note.md")).unwrap(),
        "saved before claim",
        "inspection must not replay or undo the move"
    );
    let other = std::fs::File::open(copied).unwrap();
    assert!(
        folder_claim::FolderClaim::load(&other, &receipt).is_err(),
        "copied private claim must fail custody check"
    );
}

thread_local! {
    static BEFORE_RENAME: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
    static EXIT_AFTER_RENAME: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
pub(super) fn before_rename() {
    if let Some(action) = BEFORE_RENAME.take() {
        action();
    }
}
pub(super) fn after_rename() {
    if EXIT_AFTER_RENAME.get() {
        std::process::exit(73);
    }
}

fn hold_and_move(scratch: &Path) {
    configure_file_moves(&scratch.join("private")).unwrap();
    let root = scratch.join("vault");
    let vault = Vault::select_authorized(&root).unwrap();
    BEFORE_RENAME.replace(Some(Box::new(move || {
        // The live source name changes after the last precondition check.
        // Our publisher must record the foreign destination as uncertain.
        std::fs::rename(root.join("source"), root.join("retained")).unwrap();
        std::fs::rename(root.join("replacement"), root.join("source")).unwrap();
    })));
    assert_eq!(
        place_vault_folder(
            &vault,
            "source",
            "destination",
            &std::fs::read_to_string(scratch.join("operation")).unwrap()
        ),
        FolderMoveOutcome::Uncertain
    );
    assert!(BEFORE_RENAME.take().is_none());
}

fn exercise_normal_placement(scratch: &Path) {
    use std::fs::{self, OpenOptions, Permissions};
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

    configure_file_moves(&scratch.join("publisher-private")).unwrap();
    let root = scratch.join("other-vault");
    fs::create_dir_all(root.join("notes/nested")).unwrap();
    fs::create_dir(root.join("occupied")).unwrap();
    fs::write(root.join("occupied/keep.md"), "occupant").unwrap();
    let outside = scratch.join("unselected");
    fs::create_dir(&outside).unwrap();
    symlink(&outside, root.join("redirect")).unwrap();
    let original = root.join("notes/nested/note.md");
    fs::write(&original, b"\xef\xbb\xbf# Old\r\n").unwrap();
    fs::set_permissions(root.join("notes"), Permissions::from_mode(0o750)).unwrap();
    fs::set_permissions(&original, Permissions::from_mode(0o640)).unwrap();
    let old_inode = fs::metadata(&original).unwrap().ino();
    let vault = Vault::select_authorized(&root).unwrap();

    let operation = "00000000000000000000000000000002";
    for invalid in [
        "occupied",
        "notes/child",
        "../outside",
        "missing/child",
        "redirect/child",
    ] {
        assert_eq!(
            place_vault_folder(&vault, "notes", invalid, operation),
            FolderMoveOutcome::Refused
        );
    }
    assert_eq!(
        fs::read(root.join("occupied/keep.md")).unwrap(),
        b"occupant"
    );
    assert!(inspect_vault_folder_claim(&vault, operation).is_err());
    assert!(!outside.join("child").exists());
    assert_eq!(
        place_vault_folder(&vault, "redirect", "renamed-link", operation),
        FolderMoveOutcome::Refused
    );
    let mut external = OpenOptions::new().append(true).open(&original).unwrap();
    assert_eq!(
        place_vault_folder(&vault, "notes", "Notes", operation),
        FolderMoveOutcome::Placed
    );
    let reopened = Vault::select_authorized(&root).unwrap();
    assert_eq!(
        inspect_vault_folder_claim(&reopened, operation).unwrap(),
        (FolderPlacement::Absent, FolderPlacement::Expected)
    );
    assert!(!root.join("notes").exists());
    let destination = root.join("Notes/nested/note.md");
    assert_eq!(fs::metadata(&destination).unwrap().ino(), old_inode);
    assert_eq!(fs::metadata(&destination).unwrap().mode() & 0o777, 0o640);
    assert_eq!(
        fs::metadata(root.join("Notes")).unwrap().mode() & 0o777,
        0o750
    );
    external.write_all(b"External\r\n").unwrap();
    external.sync_all().unwrap();
    assert_eq!(
        fs::read(destination).unwrap(),
        b"\xef\xbb\xbf# Old\r\nExternal\r\n"
    );
    assert_eq!(
        place_vault_folder(&reopened, "Notes", "Never", operation),
        FolderMoveOutcome::Uncertain
    );
    assert!(!root.join("Never").exists());
}

fn exercise_late_collision(scratch: &Path) {
    use std::fs;

    configure_file_moves(&scratch.join("collision-private")).unwrap();
    let root = scratch.join("collision-vault");
    fs::create_dir_all(root.join("source")).unwrap();
    fs::write(root.join("source/keep.md"), "original").unwrap();
    let vault = Vault::select_authorized(&root).unwrap();
    let destination = root.join("destination");
    BEFORE_RENAME.replace(Some(Box::new(move || {
        // Even an empty directory counts as occupied.
        fs::create_dir(destination).unwrap();
    })));
    let operation = "00000000000000000000000000000003";
    assert_eq!(
        place_vault_folder(&vault, "source", "destination", operation),
        FolderMoveOutcome::Uncertain
    );
    assert_eq!(
        inspect_vault_folder_claim(&vault, operation).unwrap(),
        (FolderPlacement::Expected, FolderPlacement::Different)
    );
    assert_eq!(fs::read(root.join("source/keep.md")).unwrap(), b"original");
    assert_eq!(fs::read_dir(root.join("destination")).unwrap().count(), 0);
}

const INTERRUPTED: &str = "00000000000000000000000000000004";

fn interrupt_placement(scratch: &Path) {
    configure_file_moves(&scratch.join("private")).unwrap();
    let vault = Vault::select_authorized(&scratch.join("restart-vault")).unwrap();
    EXIT_AFTER_RENAME.set(true);
    let result = place_vault_folder(&vault, "source", "destination", INTERRUPTED);
    panic!("Expected process exit after real placement, received {result:?}");
}

fn exercise_restart(scratch: &Path) {
    use std::fs;

    // Isolate restart from the earlier unresolved source swap.
    let restart = scratch.join("restart");
    let root = restart.join("restart-vault");
    fs::create_dir_all(root.join("source/nested")).unwrap();
    fs::write(root.join("source/nested/note.md"), "recoverable").unwrap();
    run_role("crash", &restart);
    run_role("recover", &restart);
}

fn inspect_interrupted_placement(scratch: &Path) {
    configure_file_moves(&scratch.join("private")).unwrap();
    let root = scratch.join("restart-vault");
    let vault = Vault::select_authorized(&root).unwrap();
    assert_eq!(
        inspect_vault_folder_claim(&vault, INTERRUPTED).unwrap(),
        (FolderPlacement::Absent, FolderPlacement::Expected)
    );
    let rows = pending_vault_folder_moves(&vault).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].operation_id, INTERRUPTED);
    assert_eq!(rows[0].source_path, "source");
    assert_eq!(rows[0].destination_path, "destination");
    assert_eq!(rows[0].source, FolderPlacement::Absent);
    assert_eq!(rows[0].destination, FolderPlacement::Expected);
    let other = scratch.join("other-restart-vault");
    std::fs::create_dir(&other).unwrap();
    let other = Vault::select_authorized(&other).unwrap();
    assert!(pending_vault_folder_moves(&other).unwrap().is_empty());
    assert!(inspect_vault_folder_claim(&other, INTERRUPTED).is_err());
    assert_eq!(
        std::fs::read(root.join("destination/nested/note.md")).unwrap(),
        b"recoverable"
    );
    assert_eq!(
        place_vault_folder(&vault, "destination", "new", INTERRUPTED),
        FolderMoveOutcome::Uncertain
    );
    assert!(!root.join("new").exists());
    assert!(Store::default()
        .create_vault(&vault, "destination/nested/unsafe.md", "blocked")
        .is_err());
    assert!(!root.join("destination/nested/unsafe.md").exists());
}
