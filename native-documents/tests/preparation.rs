#![cfg(target_os = "linux")]
//! Retained synthetic fixtures: no cleanup or original-file publication belongs here.
use native_documents::{
    preparation::{
        FileIdentity, Inspection, OriginalIdentity, PreparationInput, PreparationIntent,
        PreparationObligation, PreparationStore, MAX_APP_BYTES, MAX_OPERATIONS,
    },
    snapshots::SourceIdentity,
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    os::unix::fs::{symlink, DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const BASE: &str = "\u{feff}# Café\r\n混合\nconst x = <Box> 🙂 </Box>;\r\n";
const LOCAL: &str = "\u{feff}# Café!\r\n混合\nconst x = <Box> 🙂 </Box>;\r\n";
static SEQUENCE: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
    journal: PathBuf,
    target: PathBuf,
    original: File,
}
impl Fixture {
    fn new(label: &str) -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "pn-preparation-{label}-{}-{stamp}-{}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        private_directory(&root);
        let journal = root.join("journal");
        let target = root.join("target");
        private_directory(&journal);
        private_directory(&target);
        let mut original = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(target.join("note.mdx"))
            .unwrap();
        original.write_all(BASE.as_bytes()).unwrap();
        Self {
            root,
            journal,
            target,
            original,
        }
    }
    fn store(&self) -> PreparationStore {
        PreparationStore::open(directory(&self.journal)).unwrap()
    }
    fn input(&self, n: usize, base: &str, local: &str) -> PreparationInput {
        PreparationInput {
            operation_id: format!("{n:032x}"),
            target_name: "note.mdx".into(),
            expected_parent: identity(&directory(&self.target)),
            expected_original: OriginalIdentity {
                file: identity(&self.original),
                source: source_identity(base),
            },
            base: base.into(),
            local: local.into(),
        }
    }
    fn operation(&self, n: usize) -> PathBuf {
        self.journal.join(format!("op-{n:032x}"))
    }
    fn original_bytes(&self) -> Vec<u8> {
        let mut file = self.original.try_clone().unwrap();
        file.seek(SeekFrom::Start(0)).unwrap();
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        bytes
    }
}
// Intentionally no Drop cleanup: every test-created artifact is retained.
fn private_directory(path: &Path) {
    DirBuilder::new().mode(0o700).create(path).unwrap();
}
fn directory(path: &Path) -> File {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .unwrap()
}
fn identity(file: &File) -> FileIdentity {
    let metadata = file.metadata().unwrap();
    FileIdentity {
        device: metadata.dev(),
        inode: metadata.ino(),
    }
}
fn source_identity(source: &str) -> SourceIdentity {
    SourceIdentity {
        sha256: Sha256::digest(source.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
        source_bytes: source.len(),
    }
}
fn names(path: &Path) -> Vec<String> {
    let mut values = fs::read_dir(path)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    values.sort();
    values
}
fn retained_file(path: &Path, bytes: &[u8]) {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .unwrap();
    file.write_all(bytes).unwrap();
}
fn has_unknown(records: &[Inspection]) -> bool {
    records
        .iter()
        .any(|record| matches!(record, Inspection::IncompleteOrUnknown { .. }))
}

#[test]
fn exact_preparation_retains_bom_mixed_eol_unicode_without_opening_original() {
    let f = Fixture::new("exact");
    // Existing FD remains readable; new original opens would be denied to this owner.
    fs::set_permissions(f.target.join("note.mdx"), fs::Permissions::from_mode(0o0)).unwrap();
    let mut store = f.store();
    let input = f.input(1, BASE, LOCAL);
    let prepared = store
        .prepare(&directory(&f.target), input.clone())
        .expect("valid pre-publication inputs must be durably prepared");
    assert_eq!(prepared.base().as_bytes(), BASE.as_bytes());
    assert_eq!(prepared.local().as_bytes(), LOCAL.as_bytes());
    assert_eq!(prepared.intent().schema, 1);
    assert_eq!(prepared.intent().parent, input.expected_parent);
    assert_eq!(prepared.intent().expected_original, input.expected_original);
    assert_eq!(
        prepared.intent().staging.journal,
        identity(&directory(&f.journal))
    );
    assert_eq!(
        prepared.intent().staging.operation,
        identity(&directory(&f.operation(1)))
    );
    assert_eq!(prepared.intent().base, source_identity(BASE));
    assert_eq!(prepared.intent().local, source_identity(LOCAL));
    assert_eq!(
        prepared.intent().obligation,
        PreparationObligation::RetainCopiesPublicationUnconfirmed
    );
    assert_eq!(names(&f.operation(1)), vec!["base", "intent", "local"]);
    assert_eq!(
        fs::read(f.operation(1).join("base")).unwrap(),
        BASE.as_bytes()
    );
    assert_eq!(
        fs::read(f.operation(1).join("local")).unwrap(),
        LOCAL.as_bytes()
    );
    assert_eq!(f.original_bytes(), BASE.as_bytes());
    assert_eq!(
        fs::symlink_metadata(f.target.join("note.mdx"))
            .unwrap()
            .mode()
            & 0o7777,
        0
    );
    for name in ["base", "intent", "local"] {
        let m = fs::symlink_metadata(f.operation(1).join(name)).unwrap();
        assert!(m.is_file());
        assert_eq!(m.mode() & 0o7777, 0o600);
        assert_eq!(m.nlink(), 1);
    }
    assert_eq!(
        fs::symlink_metadata(f.operation(1)).unwrap().mode() & 0o7777,
        0o700
    );
}

#[test]
fn restart_reports_verified_copies_as_unconfirmed_and_duplicate_id_never_overwrites() {
    let f = Fixture::new("restart");
    let mut store = f.store();
    store
        .prepare(&directory(&f.target), f.input(2, BASE, LOCAL))
        .unwrap();
    drop(store);
    let mut reopened = f.store();
    let records = reopened.inspect().unwrap();
    assert_eq!(records.len(), 1);
    match &records[0] {
        Inspection::CopiesVerifiedUnconfirmed {
            intent,
            base,
            local,
        } => {
            assert_eq!(intent.operation_id, format!("{:032x}", 2));
            assert_eq!(base.as_bytes(), BASE.as_bytes());
            assert_eq!(local.as_bytes(), LOCAL.as_bytes());
        }
        Inspection::IncompleteOrUnknown { .. } => {
            panic!("complete copies must verify, never become Saved")
        }
    }
    let before = fs::read(f.operation(2).join("intent")).unwrap();
    assert!(reopened
        .prepare(&directory(&f.target), f.input(2, BASE, "newer local"))
        .is_err());
    assert!(reopened
        .prepare(&directory(&f.target), f.input(2, BASE, LOCAL))
        .is_err());
    assert_eq!(fs::read(f.operation(2).join("intent")).unwrap(), before);
    assert_eq!(
        fs::read(f.operation(2).join("local")).unwrap(),
        LOCAL.as_bytes()
    );
    assert_eq!(f.original_bytes(), BASE.as_bytes());
}

#[test]
fn invalid_input_and_parent_binding_refuse_before_any_operation_directory() {
    let f = Fixture::new("input");
    let mut store = f.store();
    let before = names(&f.journal);
    let valid = f.input(3, BASE, LOCAL);
    let mut candidates = Vec::new();
    for name in [
        "../note.mdx",
        "/note.mdx",
        "folder/note.mdx",
        "note\\bad.mdx",
        "note.txt",
        ".",
        "..",
    ] {
        let mut input = valid.clone();
        input.target_name = name.into();
        candidates.push(input);
    }
    for id in ["", "ABCDEF0123456789abcdef0123456789ab", "../x"] {
        let mut input = valid.clone();
        input.operation_id = id.into();
        candidates.push(input);
    }
    let mut input = valid.clone();
    input.expected_parent.inode += 1;
    candidates.push(input);
    let mut input = valid.clone();
    input.expected_original.file.inode = 0;
    candidates.push(input);
    let mut input = valid.clone();
    input.expected_original.source.sha256 = "0".repeat(64);
    candidates.push(input);
    let mut input = valid.clone();
    input.expected_original.source.source_bytes += 1;
    candidates.push(input);
    let mut input = valid.clone();
    input.local = "x".repeat(native_documents::MAX_SOURCE_BYTES + 1);
    candidates.push(input);
    for input in candidates {
        assert!(store.prepare(&directory(&f.target), input).is_err());
        assert_eq!(names(&f.journal), before, "refusal must not stage anything");
    }
    assert_eq!(f.original_bytes(), BASE.as_bytes());
}

#[test]
fn independently_opened_lock_conflicts_even_for_cloned_directory_handles() {
    let f = Fixture::new("cloned-lock");
    let handle = directory(&f.journal);
    let clone = handle.try_clone().unwrap();
    let first = PreparationStore::open(handle).unwrap();
    assert!(
        PreparationStore::open(clone).is_err(),
        "directory OFD clone must not bypass lock"
    );
    let lock = fs::symlink_metadata(f.journal.join(".lock")).unwrap();
    assert!(lock.is_file());
    assert_eq!(lock.len(), 0);
    assert_eq!(lock.mode() & 0o7777, 0o600);
    assert_eq!(lock.nlink(), 1);
    drop(first);
    assert!(PreparationStore::open(directory(&f.journal)).is_ok());
}

#[test]
fn slot_capacity_refusal_preserves_every_previous_operation() {
    let f = Fixture::new("slots");
    let mut store = f.store();
    for n in 0..MAX_OPERATIONS {
        store
            .prepare(&directory(&f.target), f.input(n, "", ""))
            .unwrap();
    }
    let before = names(&f.journal);
    assert!(store
        .prepare(&directory(&f.target), f.input(MAX_OPERATIONS, "", ""))
        .is_err());
    assert_eq!(names(&f.journal), before);
    assert_eq!(store.inspect().unwrap().len(), MAX_OPERATIONS);
    for n in 0..MAX_OPERATIONS {
        assert_eq!(fs::read(f.operation(n).join("base")).unwrap(), b"");
        assert_eq!(fs::read(f.operation(n).join("local")).unwrap(), b"");
    }
}

#[test]
fn aggregate_app_byte_capacity_is_checked_before_staging_and_bounds_inspection() {
    let f = Fixture::new("bytes");
    let mut store = f.store();
    let source = "x".repeat(native_documents::MAX_SOURCE_BYTES);
    let mut accepted = 0;
    loop {
        let before = names(&f.journal);
        match store.prepare(&directory(&f.target), f.input(accepted, &source, &source)) {
            Ok(_) => {
                accepted += 1;
                assert!(accepted <= 8);
            }
            Err(_) => {
                assert_eq!(names(&f.journal), before);
                break;
            }
        }
    }
    assert!(
        accepted >= 7,
        "a real bounded preparation must admit valid data before quota"
    );
    let records = store.inspect().unwrap();
    let inspected_bytes: usize = records
        .iter()
        .map(|record| match record {
            Inspection::CopiesVerifiedUnconfirmed { base, local, .. } => base.len() + local.len(),
            Inspection::IncompleteOrUnknown { .. } => panic!("quota cannot corrupt prior copies"),
        })
        .sum();
    assert!(inspected_bytes <= MAX_APP_BYTES);
    assert_eq!(records.len(), accepted);
    assert!(!f.operation(accepted).exists());
}

#[test]
fn unknown_or_partial_entries_are_retained_and_block_new_preparations() {
    for kind in ["unknown", "empty-op", "partial-op"] {
        let f = Fixture::new(kind);
        let path = if kind == "unknown" {
            f.journal.join("unrecognized")
        } else {
            f.operation(9)
        };
        if kind == "unknown" {
            retained_file(&path, b"retain unknown");
        } else {
            private_directory(&path);
            if kind == "partial-op" {
                retained_file(&path.join("local"), LOCAL.as_bytes());
            }
        }
        let mut store = f.store();
        let before = names(&f.journal);
        assert!(has_unknown(&store.inspect().unwrap()));
        assert!(store
            .prepare(&directory(&f.target), f.input(10, BASE, LOCAL))
            .is_err());
        assert_eq!(names(&f.journal), before);
        assert!(path.exists());
    }
}

#[test]
fn unsafe_root_and_lock_entries_are_refused_without_modifying_canaries() {
    for kind in [
        "root-mode",
        "lock-symlink",
        "lock-mode",
        "lock-hardlink",
        "lock-directory",
        "lock-nonempty",
    ] {
        let f = Fixture::new(kind);
        let lock = f.journal.join(".lock");
        match kind {
            "root-mode" => {
                fs::set_permissions(&f.journal, fs::Permissions::from_mode(0o750)).unwrap()
            }
            "lock-symlink" => symlink(f.target.join("note.mdx"), &lock).unwrap(),
            "lock-directory" => private_directory(&lock),
            "lock-hardlink" => {
                let other = f.root.join("lock-canary");
                retained_file(&other, b"");
                fs::hard_link(&other, &lock).unwrap();
            }
            "lock-mode" => {
                retained_file(&lock, b"");
                fs::set_permissions(&lock, fs::Permissions::from_mode(0o644)).unwrap();
            }
            "lock-nonempty" => retained_file(&lock, b"must not truncate"),
            _ => unreachable!(),
        }
        let before = names(&f.journal);
        assert!(PreparationStore::open(directory(&f.journal)).is_err());
        assert_eq!(names(&f.journal), before);
        assert_eq!(f.original_bytes(), BASE.as_bytes());
        if kind == "lock-nonempty" {
            assert_eq!(fs::read(lock).unwrap(), b"must not truncate");
        }
    }
}

#[test]
fn corrupt_oversized_and_unknown_schema_intents_block_without_repair() {
    for kind in ["corrupt", "oversized", "schema", "extra-field"] {
        let f = Fixture::new(kind);
        let mut store = f.store();
        store
            .prepare(&directory(&f.target), f.input(11, BASE, LOCAL))
            .unwrap();
        drop(store);
        let intent_path = f.operation(11).join("intent");
        let bytes = if kind == "corrupt" {
            b"not an intent".to_vec()
        } else if kind == "oversized" {
            vec![b'x'; native_documents::MAX_SOURCE_BYTES + 4096]
        } else {
            let mut header: serde_json::Value =
                serde_json::from_slice(&fs::read(&intent_path).unwrap()).unwrap();
            if kind == "schema" {
                header["intent"]["schema"] = 99.into();
            } else {
                header["unexpected"] = true.into();
            }
            serde_json::to_vec(&header).unwrap()
        };
        fs::write(&intent_path, &bytes).unwrap();
        let mut reopened = f.store();
        assert!(has_unknown(&reopened.inspect().unwrap()));
        assert!(reopened
            .prepare(&directory(&f.target), f.input(12, BASE, LOCAL))
            .is_err());
        assert_eq!(fs::read(&intent_path).unwrap(), bytes);
        assert_eq!(
            fs::read(f.operation(11).join("base")).unwrap(),
            BASE.as_bytes()
        );
        assert_eq!(f.original_bytes(), BASE.as_bytes());
    }
}

#[test]
fn unsafe_copy_entries_are_not_followed_or_adopted() {
    for kind in ["symlink", "hardlink", "public", "extra-name"] {
        let f = Fixture::new(kind);
        let mut store = f.store();
        store
            .prepare(&directory(&f.target), f.input(13, BASE, LOCAL))
            .unwrap();
        drop(store);
        let base = f.operation(13).join("base");
        match kind {
            "symlink" => {
                fs::rename(&base, f.root.join("retained-original-base")).unwrap();
                symlink(f.target.join("note.mdx"), &base).unwrap();
            }
            "hardlink" => fs::hard_link(&base, f.root.join("retained-base-alias")).unwrap(),
            "public" => fs::set_permissions(&base, fs::Permissions::from_mode(0o644)).unwrap(),
            "extra-name" => retained_file(&f.operation(13).join("unexpected"), b"retain"),
            _ => unreachable!(),
        }
        let mut reopened = f.store();
        assert!(has_unknown(&reopened.inspect().unwrap()));
        assert!(reopened
            .prepare(&directory(&f.target), f.input(14, BASE, LOCAL))
            .is_err());
        assert_eq!(f.original_bytes(), BASE.as_bytes());
        assert!(base.symlink_metadata().is_ok());
    }
}

#[test]
fn same_bytes_at_replaced_staging_inodes_are_unconfirmed_unknown_not_adopted() {
    for name in ["base", "local", "intent"] {
        let f = Fixture::new("replaced-inode");
        let mut store = f.store();
        store
            .prepare(&directory(&f.target), f.input(15, BASE, LOCAL))
            .unwrap();
        drop(store);
        let path = f.operation(15).join(name);
        let bytes = fs::read(&path).unwrap();
        let old_inode = fs::symlink_metadata(&path).unwrap().ino();
        fs::rename(&path, f.root.join(format!("retained-{name}"))).unwrap();
        retained_file(&path, &bytes);
        assert_ne!(fs::symlink_metadata(&path).unwrap().ino(), old_inode);
        let mut reopened = f.store();
        assert!(has_unknown(&reopened.inspect().unwrap()));
        assert!(reopened
            .prepare(&directory(&f.target), f.input(16, BASE, LOCAL))
            .is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(f.original_bytes(), BASE.as_bytes());
    }
}

#[test]
fn moved_or_copied_operation_directories_do_not_transfer_the_journal_binding() {
    for copied in [false, true] {
        let f = Fixture::new("relocated-operation");
        let mut store = f.store();
        store
            .prepare(&directory(&f.target), f.input(17, BASE, LOCAL))
            .unwrap();
        drop(store);
        let other = f.root.join("other-journal");
        private_directory(&other);
        let destination = other.join(format!("op-{:032x}", 17));
        if copied {
            private_directory(&destination);
            for name in ["intent", "base", "local"] {
                retained_file(
                    &destination.join(name),
                    &fs::read(f.operation(17).join(name)).unwrap(),
                );
            }
        } else {
            fs::rename(f.operation(17), &destination).unwrap();
        }
        let mut other_store = PreparationStore::open(directory(&other)).unwrap();
        assert!(has_unknown(&other_store.inspect().unwrap()));
        assert!(other_store
            .prepare(&directory(&f.target), f.input(18, BASE, LOCAL))
            .is_err());
        assert_eq!(fs::read(destination.join("base")).unwrap(), BASE.as_bytes());
        assert_eq!(
            fs::read(destination.join("local")).unwrap(),
            LOCAL.as_bytes()
        );
        assert_eq!(f.original_bytes(), BASE.as_bytes());
    }
}

#[test]
fn closed_input_rejects_unknown_fields_without_any_filesystem_authority() {
    let identity = serde_json::json!({"device": 1, "inode": 2});
    let mut value = serde_json::json!({
        "operationId": "a".repeat(32), "targetName": "note.mdx",
        "expectedParent": identity,
        "expectedOriginal": {"file": {"device": 1, "inode": 3},
            "source": {"sha256": "0".repeat(64), "sourceBytes": 0}},
        "base": "", "local": ""
    });
    value["unexpected"] = true.into();
    assert!(serde_json::from_value::<PreparationInput>(value).is_err());
}

#[test]
fn a_valid_checksum_cannot_authorize_invalid_persisted_intent_semantics() {
    for kind in ["schema", "target", "original-base", "parent", "staging"] {
        let f = Fixture::new("checksummed-invalid");
        let mut store = f.store();
        store
            .prepare(&directory(&f.target), f.input(19, BASE, LOCAL))
            .unwrap();
        drop(store);
        let path = f.operation(19).join("intent");
        let record: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let mut intent: PreparationIntent =
            serde_json::from_value(record["intent"].clone()).unwrap();
        match kind {
            "schema" => intent.schema = 99,
            "target" => intent.target_name = "../note.mdx".into(),
            "original-base" => intent.expected_original.source.sha256 = "0".repeat(64),
            "parent" => intent.parent.inode = 0,
            "staging" => intent.staging.local = intent.staging.base,
            _ => unreachable!(),
        }
        // Correct canonical checksum; rejection must come from semantic/identity
        // validation rather than the deliberately corrupted checksum in other cases.
        let mut digest = Sha256::new();
        digest.update(b"programmable-notes:preparation-v1\0");
        digest.update(serde_json::to_vec(&intent).unwrap());
        let checksum: String = digest
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let bytes =
            serde_json::to_vec(&serde_json::json!({"intent": intent, "checksum": checksum}))
                .unwrap();
        fs::write(&path, &bytes).unwrap();
        let mut reopened = f.store();
        let before = names(&f.journal);
        assert!(
            has_unknown(&reopened.inspect().unwrap()),
            "valid checksum is not authority: {kind}"
        );
        assert!(reopened
            .prepare(&directory(&f.target), f.input(20, BASE, LOCAL))
            .is_err());
        assert_eq!(names(&f.journal), before);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(f.original_bytes(), BASE.as_bytes());
    }
}

#[test]
fn replaced_active_lock_refuses_old_handle_without_staging_or_discarding_evidence() {
    let f = Fixture::new("replaced-lock");
    let mut store = f.store();
    store
        .prepare(&directory(&f.target), f.input(21, BASE, LOCAL))
        .unwrap();
    let old_lock = f.root.join("retained-old-lock");
    fs::rename(f.journal.join(".lock"), &old_lock).unwrap();
    retained_file(&f.journal.join(".lock"), b"");
    assert_ne!(
        fs::metadata(&old_lock).unwrap().ino(),
        fs::metadata(f.journal.join(".lock")).unwrap().ino()
    );
    let before = names(&f.journal);
    assert!(store.inspect().is_err());
    assert!(store
        .prepare(&directory(&f.target), f.input(22, BASE, LOCAL))
        .is_err());
    assert_eq!(names(&f.journal), before);
    assert_eq!(fs::read(&old_lock).unwrap(), b"");
    assert_eq!(fs::read(f.journal.join(".lock")).unwrap(), b"");
    assert_eq!(
        fs::read(f.operation(21).join("local")).unwrap(),
        LOCAL.as_bytes()
    );
    assert_eq!(f.original_bytes(), BASE.as_bytes());
}
