use super::*;
use crate::{Document, Store, Vault};
use std::{
    fs::{self, File, Permissions},
    os::unix::fs::{symlink, PermissionsExt},
    path::PathBuf,
};

struct Fixture {
    root: PathBuf,
    vault_dir: PathBuf,
    journal_dir: PathBuf,
    vault: Vault,
    documents: Store,
    note: Document,
}
const OP: &str = "00000000000000000000000000000001";
const BYTES: &str = "\u{feff}# Retained\r\n<Exact value={1} />\n";

impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("pn-move-intent-{}", crate::random_id().unwrap()));
        let vault_dir = root.join("vault");
        fs::create_dir_all(vault_dir.join("folder")).unwrap();
        let journal_dir = root.join("journal");
        fs::create_dir(&journal_dir).unwrap();
        fs::set_permissions(&journal_dir, Permissions::from_mode(0o700)).unwrap();
        let vault = Vault::select_authorized(&vault_dir).unwrap();
        let mut documents = Store::default();
        let note = documents.create_vault(&vault, "one.md", BYTES).unwrap();
        Self {
            root,
            vault_dir,
            journal_dir,
            vault,
            documents,
            note,
        }
    }
    fn journal(&self) -> RelocationIntents {
        RelocationIntents::open(File::open(&self.journal_dir).unwrap()).unwrap()
    }
    fn arm(&self, journal: &mut RelocationIntents, id: &str) -> Result<MoveIntent, IntentError> {
        journal.arm(
            &self.documents,
            &self.vault,
            &self.note.id,
            &self.note.revision,
            "folder/two.md",
            id,
        )
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
fn relocation_intent_restart_requires_fresh_vault_authority_and_only_reports_placement() {
    let f = Fixture::new();
    let mut journal = f.journal();
    let armed = f.arm(&mut journal, OP).unwrap();
    assert_eq!(armed.source.logical_path, "one.md");
    assert_eq!(armed.destination.logical_path, "folder/two.md");
    assert_eq!(
        armed.expected.contents,
        crate::snapshots::SourceIdentity::of(BYTES)
    );
    assert_eq!(
        fs::read(f.vault_dir.join("one.md")).unwrap(),
        BYTES.as_bytes()
    );
    assert!(!f.vault_dir.join("folder/two.md").exists());
    assert!(f.arm(&mut journal, OP).is_err());
    drop(journal);
    let moved_root = f.root.join("renamed");
    fs::rename(&f.vault_dir, &moved_root).unwrap();
    fs::create_dir(&f.vault_dir).unwrap();
    let replacement = Vault::select_authorized(&f.vault_dir).unwrap();
    let journal = f.journal();
    assert!(matches!(
        journal.inspect(&replacement).unwrap().as_slice(),
        [Inspection::OtherVault { .. }]
    ));
    let chosen = Vault::select_authorized(&moved_root).unwrap();
    let before = journal.inspect(&chosen).unwrap();
    assert!(matches!(
        before.as_slice(),
        [Inspection::ArmedUnconfirmed {
            source: EndpointObservation::Expected,
            destination: EndpointObservation::Absent,
            ..
        }]
    ));
    fs::rename(moved_root.join("one.md"), moved_root.join("folder/two.md")).unwrap();
    let after = journal.inspect(&chosen).unwrap();
    assert!(matches!(
        after.as_slice(),
        [Inspection::ArmedUnconfirmed {
            source: EndpointObservation::Absent,
            destination: EndpointObservation::Expected,
            ..
        }]
    ));
}

#[test]
fn relocation_intent_partial_corrupt_aliases_and_occupied_targets_fail_closed() {
    let f = Fixture::new();
    let mut journal = f.journal();
    assert!(RelocationIntents::open(File::open(&f.journal_dir).unwrap()).is_err());
    assert!(f.arm(&mut journal, "../bad").is_err());
    fs::write(f.vault_dir.join("folder/two.md"), "occupant").unwrap();
    assert!(f.arm(&mut journal, OP).is_err());
    assert_eq!(
        fs::read(f.vault_dir.join("folder/two.md")).unwrap(),
        b"occupant"
    );
    fs::rename(
        f.vault_dir.join("folder/two.md"),
        f.vault_dir.join("occupant.md"),
    )
    .unwrap();
    let slot = f.journal_dir.join(format!("{OP}.preparing"));
    fs::write(&slot, b"partial").unwrap();
    fs::set_permissions(&slot, Permissions::from_mode(0o600)).unwrap();
    assert!(matches!(
        journal.inspect(&f.vault).unwrap().as_slice(),
        [Inspection::Preparing { .. }]
    ));
    assert!(f.arm(&mut journal, OP).is_err());
    assert_eq!(fs::read(&slot).unwrap(), b"partial");
    fs::rename(slot, f.journal_dir.join(format!("{OP}.armed"))).unwrap();
    assert!(matches!(
        journal.inspect(&f.vault).unwrap().as_slice(),
        [Inspection::Invalid { .. }]
    ));
    assert!(f
        .arm(&mut journal, "00000000000000000000000000000002")
        .is_err());
    symlink(f.vault_dir.join("one.md"), f.journal_dir.join("unknown")).unwrap();
    assert!(journal
        .inspect(&f.vault)
        .unwrap()
        .iter()
        .any(|row| matches!(row, Inspection::Invalid { operation_id: None })));
    assert_eq!(
        fs::read(f.vault_dir.join("one.md")).unwrap(),
        BYTES.as_bytes()
    );
}

thread_local! {
    static FAULT: std::cell::Cell<Option<&'static str>> = const { std::cell::Cell::new(None) };
}
pub(super) fn interrupt_at(point: &'static str) -> Result<(), IntentError> {
    if FAULT.get() == Some(point) {
        FAULT.set(None);
        Err(IntentError::Incomplete)
    } else {
        Ok(())
    }
}

#[test]
fn relocation_intent_interruptions_on_either_side_of_arming_preserve_exact_metadata_and_notes() {
    for phase in ["record-written", "prepared", "renamed-before-sync", "armed"] {
        let f = Fixture::new();
        let mut journal = f.journal();
        FAULT.set(Some(phase));
        assert!(matches!(
            f.arm(&mut journal, OP),
            Err(IntentError::Incomplete)
        ));
        drop(journal);
        let mut reopened = f.journal();
        let selected = Vault::select_authorized(&f.vault_dir).unwrap();
        let rows = reopened.inspect(&selected).unwrap();
        match phase {
            "prepared" | "record-written" => assert!(
                matches!(rows.as_slice(),[Inspection::Preparing{operation_id}] if operation_id==OP)
            ),
            _ => assert!(matches!(
                rows.as_slice(),
                [Inspection::ArmedUnconfirmed {
                    source: EndpointObservation::Expected,
                    destination: EndpointObservation::Absent,
                    ..
                }]
            )),
        }
        assert!(f.arm(&mut reopened, OP).is_err());
        assert_eq!(
            fs::read(f.vault_dir.join("one.md")).unwrap(),
            BYTES.as_bytes()
        );
        assert!(!f.vault_dir.join("folder/two.md").exists());
    }
}

#[test]
fn relocation_intent_inspection_reports_changed_parent_and_keeps_an_escaped_inode_unresolved() {
    let f = Fixture::new();
    let mut journal = f.journal();
    f.arm(&mut journal, OP).unwrap();
    assert!(f
        .arm(&mut journal, "00000000000000000000000000000002")
        .is_err());
    fs::rename(f.vault_dir.join("folder"), f.vault_dir.join("detached")).unwrap();
    fs::create_dir(f.vault_dir.join("folder")).unwrap();
    fs::rename(
        f.vault_dir.join("one.md"),
        f.root.join("externally-moved.md"),
    )
    .unwrap();
    fs::write(f.vault_dir.join("one.md"), "another writer").unwrap();
    let rows = journal.inspect(&f.vault).unwrap();
    assert!(
        matches!(rows.as_slice(),[Inspection::ArmedUnconfirmed {source:EndpointObservation::Other(file), destination:EndpointObservation::ParentChanged,..}] if file.contents == crate::snapshots::SourceIdentity::of("another writer"))
    );
    assert_eq!(
        fs::read(f.root.join("externally-moved.md")).unwrap(),
        BYTES.as_bytes()
    );
}

#[test]
fn relocation_intent_rejects_copied_records_hardlinks_oversized_reads_and_foreign_names() {
    let f = Fixture::new();
    let mut journal = f.journal();
    f.arm(&mut journal, OP).unwrap();
    let path = f.journal_dir.join(format!("{OP}.armed"));
    let retained = f.root.join("retained");
    fs::rename(&path, &retained).unwrap();
    fs::copy(&retained, &path).unwrap();
    let invalid = || {
        assert!(
            matches!(journal.inspect(&f.vault).unwrap().as_slice(),[Inspection::Invalid{ operation_id:Some(id) }] if id==OP)
        )
    };
    invalid();
    fs::rename(&path, f.root.join("copy")).unwrap();
    fs::hard_link(&retained, &path).unwrap();
    invalid();
    fs::rename(&path, f.root.join("alias")).unwrap();
    File::create(&path)
        .unwrap()
        .set_len((MAX_RECORD_BYTES + 1) as u64)
        .unwrap();
    fs::set_permissions(&path, Permissions::from_mode(0o600)).unwrap();
    invalid();
    assert!(f
        .arm(&mut journal, "00000000000000000000000000000002")
        .is_err());
    assert_eq!(
        fs::read(f.vault_dir.join("one.md")).unwrap(),
        BYTES.as_bytes()
    );
}

#[test]
fn relocation_intent_capacity_includes_all_retained_records_without_eviction() {
    let mut f = Fixture::new();
    let mut journal = f.journal();
    for index in 0..MAX_OPERATIONS {
        let source = format!("note-{index}.md");
        let note = f.documents.create_vault(&f.vault, &source, "").unwrap();
        journal
            .arm(
                &f.documents,
                &f.vault,
                &note.id,
                &note.revision,
                &format!("copy-{index}.md"),
                &format!("{index:032x}"),
            )
            .unwrap();
        f.documents.close(&note.id).unwrap();
    }
    assert_eq!(
        fs::read_dir(&f.journal_dir).unwrap().count(),
        MAX_OPERATIONS
    );
    assert!(f
        .arm(&mut journal, "ffffffffffffffffffffffffffffffff")
        .is_err());
    assert_eq!(journal.inspect(&f.vault).unwrap().len(), MAX_OPERATIONS);
    assert_eq!(
        fs::read_dir(&f.journal_dir).unwrap().count(),
        MAX_OPERATIONS
    );
}

#[test]
fn relocation_intent_encoding_accepts_two_maximum_paths_and_rejects_checksummed_invalid_metadata() {
    let f = Fixture::new();
    let mut journal = f.journal();
    let mut intent = f.arm(&mut journal, OP).unwrap();
    let record_path = f.journal_dir.join(format!("{OP}.armed"));
    let journal_id = file_identity(&fs::metadata(&f.journal_dir).unwrap());
    let record_id = file_identity(&fs::metadata(&record_path).unwrap());
    let parents = vec!["\u{1}".repeat(250); 16].join("/");
    let fill = 4096 - parents.len() - 1 - 3;
    intent.source.logical_path = format!("{parents}/{}.md", "\u{1}".repeat(fill));
    intent.destination.logical_path = format!("{parents}/{}.md", "\u{2}".repeat(fill));
    assert_eq!(intent.source.logical_path.len(), 4096);
    let bytes = record::encode(&intent, journal_id, record_id).unwrap();
    assert!(bytes.len() > 4096 && bytes.len() <= MAX_RECORD_BYTES);
    assert_eq!(
        record::decode(&bytes, OP, journal_id, record_id).unwrap(),
        intent
    );
    intent.expected.contents.source_bytes = crate::MAX_SOURCE_BYTES + 1;
    fs::write(
        &record_path,
        record::encode(&intent, journal_id, record_id).unwrap(),
    )
    .unwrap();
    assert!(
        matches!(journal.inspect(&f.vault).unwrap().as_slice(),[Inspection::Invalid { operation_id:Some(id) }] if id==OP)
    );
    assert_eq!(
        fs::read(f.vault_dir.join("one.md")).unwrap(),
        BYTES.as_bytes()
    );
}

#[test]
fn relocation_intent_restart_refuses_recycled_root_and_both_parent_generations() {
    let f = Fixture::new();
    let mut journal = f.journal();
    let original = f.arm(&mut journal, OP).unwrap();
    drop(journal);
    let record_path = f.journal_dir.join(format!("{OP}.armed"));
    let directory = file_identity(&fs::metadata(&f.journal_dir).unwrap());
    let slot = file_identity(&fs::metadata(&record_path).unwrap());
    let fresh = Vault::select_authorized(&f.vault_dir).unwrap();
    // Earlier journals contained only device/inode. A freshly authorized
    // vault cannot supply the missing historical generation on their behalf.
    let mut encoded =
        String::from_utf8(record::encode(&original, directory, slot).unwrap()).unwrap();
    for subject in [
        &original.root,
        &original.source.parent,
        &original.destination.parent,
    ] {
        encoded = encoded.replace(
            &serde_json::to_string(subject).unwrap(),
            &serde_json::to_string(&subject.file).unwrap(),
        );
    }
    encoded = encoded.replace("\"schema\":2", "\"schema\":1");
    let bound = encoded
        .strip_prefix("{\"bound\":")
        .unwrap()
        .split_once(",\"checksum\":")
        .unwrap()
        .0;
    use sha2::{Digest, Sha256};
    let mut checksum = Sha256::new();
    checksum.update(b"programmable-notes:relocation-intent-v1\0");
    checksum.update(bound.as_bytes());
    let hash: String = checksum
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let legacy = format!("{{\"bound\":{bound},\"checksum\":\"{hash}\"}}");
    fs::write(&record_path, legacy.as_bytes()).unwrap();
    assert!(matches!(
        f.journal().inspect(&fresh).unwrap().as_slice(),
        [Inspection::Invalid { .. }]
    ));
    assert_eq!(fs::read(&record_path).unwrap(), legacy.as_bytes());
    for changed in ["root", "source", "destination"] {
        let mut persisted = original.clone();
        let subject = match changed {
            "root" => &mut persisted.root,
            "source" => &mut persisted.source.parent,
            _ => &mut persisted.destination.parent,
        };
        // Model the same dev/inode in the same filesystem with a different export handle.
        subject.handle[0] ^= 1;
        fs::write(
            &record_path,
            record::encode(&persisted, directory, slot).unwrap(),
        )
        .unwrap();
        let rows = f.journal().inspect(&fresh).unwrap();
        match changed {
            "root" => assert!(matches!(rows.as_slice(), [Inspection::OtherVault { .. }])),
            "source" => assert!(matches!(
                rows.as_slice(),
                [Inspection::ArmedUnconfirmed {
                    source: EndpointObservation::ParentChanged,
                    destination: EndpointObservation::Absent,
                    ..
                }]
            )),
            _ => assert!(matches!(
                rows.as_slice(),
                [Inspection::ArmedUnconfirmed {
                    source: EndpointObservation::Expected,
                    destination: EndpointObservation::ParentChanged,
                    ..
                }]
            )),
        }
    }
}

thread_local! { static EXIT_AFTER_RENAME: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }
thread_local! { static INTERLEAVE: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) }; }
pub(super) fn before_file_rename() {
    if let Some(action) = INTERLEAVE.take() {
        action();
    }
}
pub(super) fn after_file_rename() {
    if EXIT_AFTER_RENAME.get() {
        std::process::exit(73);
    }
}

#[test]
fn file_move_process_death_retains_placement_and_requires_scoped_receipt_before_new_publication() {
    use std::{
        io::{Read, Write},
        process::{Command, Stdio},
    };
    // The parent runs this exact case in an isolated test process for both roles.
    // The test-only hook exits after the real syscall, before any terminal receipt.
    let invoked = std::env::args().any(|arg| arg == "pn-file-move-crash-child-stdin");
    if invoked {
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).unwrap();
        let (role, path) = input.split_once('\n').unwrap();
        let dir = std::path::Path::new(path);
        super::configure_file_moves(&dir.join("private")).unwrap();
        let vault = Vault::select_authorized(&dir.join("vault")).unwrap();
        let mut store = Store::default();
        if role == "mounts" {
            let note = store
                .open_vault(&vault, &["one.md".into()])
                .unwrap()
                .pop()
                .unwrap();
            super::file_move::verify_mount_identity_controls(&vault, &store, &note);
            return;
        }
        if role == "interference" {
            let outsider = dir.join("vault/folder/in-use.md");
            let replacement = outsider.clone();
            let note = store.create_vault(&vault, "race-input.md", "base").unwrap();
            let first = format!("{}0000000000000001", &note.id[..16]);
            INTERLEAVE.replace(Some(Box::new(move || {
                fs::write(replacement, b"other writer").unwrap()
            })));
            assert_eq!(
                store.move_vault_file(
                    &vault,
                    &note.id,
                    &note.revision,
                    "race-input.md",
                    "folder/in-use.md",
                    &first
                ),
                FileMoveOutcome::Refused
            );
            store
                .acknowledge_vault_file_move(
                    &vault,
                    &note.id,
                    &note.revision,
                    "race-input.md",
                    "folder/in-use.md",
                    &first,
                )
                .unwrap();
            assert_eq!(fs::read(outsider).unwrap(), b"other writer");
            let local = store
                .create_vault(&vault, "interference.md", "base")
                .unwrap();
            let path = dir.join("vault/interference.md");
            let previous = dir.join("vault/older.md");
            INTERLEAVE.replace(Some(Box::new(move || {
                fs::rename(&path, previous).unwrap();
                fs::write(path, b"new external file").unwrap();
            })));
            let op = format!("{}0000000000000001", &local.id[..16]);
            assert_eq!(
                store.move_vault_file(
                    &vault,
                    &local.id,
                    &local.revision,
                    "interference.md",
                    "folder/result.md",
                    &op
                ),
                FileMoveOutcome::Uncertain
            );
            let row = inspect_pending_vault_file_move(&vault, &op).unwrap();
            assert_eq!((row.source, row.destination), ("absent", "different"));
            assert_eq!(fs::read(dir.join("vault/older.md")).unwrap(), b"base");
            assert_eq!(
                fs::read(dir.join("vault/folder/result.md")).unwrap(),
                b"new external file"
            );
            assert!(store
                .save(&local.id, &local.revision, "wrong destination")
                .is_err());
            store
                .create_vault(&vault, "still-healthy.md", "unrelated")
                .unwrap();
            return;
        }
        if role == "publication" {
            let note = store
                .open_vault(&vault, &["one.md".into()])
                .unwrap()
                .pop()
                .unwrap();
            let first = format!("{}0000000000000001", &note.id[..16]);
            FAULT.set(Some("move-before-link"));
            assert_eq!(
                store.move_vault_file(
                    &vault,
                    &note.id,
                    &note.revision,
                    "one.md",
                    "folder/two.md",
                    &first
                ),
                FileMoveOutcome::Refused
            );
            assert_eq!(
                FAULT.get(),
                None,
                "pre-link refusal must originate inside staged publication"
            );
            assert_eq!(
                store.inspect_vault_file_move(
                    &vault,
                    &note.id,
                    &note.revision,
                    "one.md",
                    "folder/two.md",
                    &first
                ),
                FileMoveOutcome::Refused
            );
            store
                .acknowledge_vault_file_move(
                    &vault,
                    &note.id,
                    &note.revision,
                    "one.md",
                    "folder/two.md",
                    &first,
                )
                .unwrap();
            assert!(pending_vault_file_moves(&vault).unwrap().is_empty());
            let missing = format!("{}0000000000000002", &note.id[..16]);
            FAULT.set(Some("move-link-absent"));
            assert_eq!(
                store.move_vault_file(
                    &vault,
                    &note.id,
                    &note.revision,
                    "one.md",
                    "folder/two.md",
                    &missing
                ),
                FileMoveOutcome::Refused
            );
            assert_eq!(FAULT.get(), None);
            assert_eq!(
                store.inspect_vault_file_move(
                    &vault,
                    &note.id,
                    &note.revision,
                    "one.md",
                    "folder/two.md",
                    &missing
                ),
                FileMoveOutcome::Refused
            );
            store
                .acknowledge_vault_file_move(
                    &vault,
                    &note.id,
                    &note.revision,
                    "one.md",
                    "folder/two.md",
                    &missing,
                )
                .unwrap();
            let second = format!("{}0000000000000003", &note.id[..16]);
            FAULT.set(Some("move-after-link"));
            assert_eq!(
                store.move_vault_file(
                    &vault,
                    &note.id,
                    &note.revision,
                    "one.md",
                    "folder/two.md",
                    &second
                ),
                FileMoveOutcome::Uncertain
            );
            let row = inspect_pending_vault_file_move(&vault, &second).unwrap();
            assert_eq!(
                (row.status, row.source, row.destination),
                ("uncertain", "matches", "absent")
            );
            assert!(acknowledge_pending_vault_file_move(
                &vault,
                &second,
                row.observation_id.as_deref().unwrap()
            )
            .is_err());
            store
                .release_file_move_for_recovery(
                    &vault,
                    &note.id,
                    &note.revision,
                    "one.md",
                    "folder/two.md",
                    &second,
                )
                .unwrap();
            acknowledge_pending_vault_file_move(
                &vault,
                &second,
                row.observation_id.as_deref().unwrap(),
            )
            .unwrap();
            assert_eq!(
                fs::read(dir.join("vault/one.md")).unwrap(),
                BYTES.as_bytes()
            );
            assert!(!dir.join("vault/folder/two.md").exists());
            return;
        }
        if role == "move" {
            let note = store
                .open_vault(&vault, &["one.md".into()])
                .unwrap()
                .pop()
                .unwrap();
            EXIT_AFTER_RENAME.set(true);
            store.move_vault_file(
                &vault,
                &note.id,
                &note.revision,
                "one.md",
                "folder/two.md",
                &format!("{}0000000000000001", &note.id[..16]),
            );
            panic!("dispatched rename was not reached");
        }
        let op = super::pending_vault_file_moves(&vault)
            .unwrap()
            .remove(0)
            .operation_id;
        let other = Vault::select_authorized(&dir.join("other")).unwrap();
        assert!(super::pending_vault_file_moves(&other).unwrap().is_empty());
        assert!(super::inspect_pending_vault_file_move(&other, &op).is_err());
        let before = super::inspect_pending_vault_file_move(&vault, &op).unwrap();
        assert_eq!(
            (before.status, before.source, before.destination),
            ("uncertain", "absent", "matches")
        );
        let reviewed = super::inspect_pending_vault_file_move(&vault, &op).unwrap();
        assert!(super::acknowledge_pending_vault_file_move(
            &vault,
            &op,
            before.observation_id.as_deref().unwrap()
        )
        .is_err());
        fs::write(dir.join("vault/folder/two.md"), "different").unwrap();
        assert!(super::acknowledge_pending_vault_file_move(
            &vault,
            &op,
            reviewed.observation_id.as_deref().unwrap()
        )
        .is_err());
        assert!(store.create_vault(&vault, "one.md", "overlap").is_err());
        let healthy = store.create_vault(&vault, "healthy.md", "healthy").unwrap();
        store
            .save(&healthy.id, &healthy.revision, "healthy again")
            .unwrap();
        fs::write(dir.join("vault/folder/two.md"), BYTES).unwrap();
        let exact = super::inspect_pending_vault_file_move(&vault, &op).unwrap();
        super::acknowledge_pending_vault_file_move(
            &vault,
            &op,
            exact.observation_id.as_deref().unwrap(),
        )
        .unwrap();
        assert!(super::pending_vault_file_moves(&vault).unwrap().is_empty());
        assert!(!dir.join("vault/one.md").exists());
        assert_eq!(
            fs::read(dir.join("vault/folder/two.md")).unwrap(),
            BYTES.as_bytes()
        );
        return;
    }
    let f = Fixture::new();
    fs::create_dir(f.root.join("other")).unwrap();
    for (role, exit) in [
        ("mounts", 0),
        ("publication", 0),
        ("move", 73),
        ("inspect", 0),
        ("interference", 0),
    ] {
        let isolated = (role == "mounts").then(Fixture::new);
        let root = &isolated.as_ref().unwrap_or(&f).root;
        let mut process=Command::new(std::env::current_exe().unwrap())
            .args(["--exact","relocation_intent::tests::file_move_process_death_retains_placement_and_requires_scoped_receipt_before_new_publication","--skip","pn-file-move-crash-child-stdin","--nocapture"])
            .stdin(Stdio::piped()).spawn().unwrap();
        process
            .stdin
            .take()
            .unwrap()
            .write_all(format!("{role}\n{}", root.display()).as_bytes())
            .unwrap();
        assert_eq!(process.wait().unwrap().code(), Some(exit));
    }
}
