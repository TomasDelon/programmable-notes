#![cfg(target_os = "linux")]
use native_documents::snapshots::{Input, ReconciliationInput, Recovery};
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

fn fixture() -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "pn-reconciliation-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&root).unwrap();
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    root
}
fn input() -> ReconciliationInput {
    ReconciliationInput {
        set_id: "b".repeat(32),
        name: "note.mdx".into(),
        base: "\u{feff}# Base\r\n<Opaque x={1}/>\n".into(),
        local: "\u{feff}# Local\r\n<Opaque x={1}/>\n".into(),
        external: "\u{feff}# Base\r\n<Opaque x={2}/>\n".into(),
    }
}

#[test]
fn retained_set_is_exact_idempotent_and_survives_restart() {
    let root = fixture();
    let first = Recovery::open(&root)
        .unwrap()
        .retain_reconciliation(input())
        .unwrap();
    assert!(first.iter().all(|record| record.durable));
    assert_eq!(first.len(), 3);
    let expected = input();
    let store = Recovery::open_readonly(&root).unwrap().unwrap();
    for (record, source) in first
        .iter()
        .zip([expected.local, expected.base, expected.external])
    {
        assert_eq!(store.restore(&record.snapshot.file).unwrap(), source);
        assert_eq!(record.snapshot.metadata.schema, 2);
    }
    drop(store);
    let second = Recovery::open(&root)
        .unwrap()
        .retain_reconciliation(input())
        .unwrap();
    assert_eq!(
        first.iter().map(|r| &r.snapshot.id).collect::<Vec<_>>(),
        second.iter().map(|r| &r.snapshot.id).collect::<Vec<_>>()
    );
    assert_eq!(
        Recovery::open_readonly(&root)
            .unwrap()
            .unwrap()
            .list()
            .unwrap()
            .snapshots
            .len(),
        3
    );
}

#[test]
fn changed_manifest_refuses_before_publishing_any_new_role() {
    let root = fixture();
    let mut store = Recovery::open(&root).unwrap();
    store.retain_reconciliation(input()).unwrap();
    let before = fs::read_dir(&root).unwrap().count();
    let mut changed = input();
    changed.external.push_str("newer disk");
    assert!(store.retain_reconciliation(changed).is_err());
    assert_eq!(fs::read_dir(&root).unwrap().count(), before);
}

#[test]
fn ordinary_append_cannot_rotate_a_protected_lineage() {
    let root = fixture();
    let mut store = Recovery::open(&root).unwrap();
    let records = store.retain_reconciliation(input()).unwrap();
    let local = &records[0].snapshot;
    assert!(store
        .append(Input {
            document_id: local.metadata.document_id.clone(),
            name: local.metadata.name.clone(),
            baseline: local.metadata.baseline.clone(),
            parent: Some(local.id.clone()),
            source: "replacement".into(),
        })
        .is_err());
    assert_eq!(store.restore(&local.file).unwrap(), input().local);
}

#[test]
fn retained_set_preflights_capacity_without_pruning_existing_records() {
    let root = fixture();
    let mut store = Recovery::open(&root).unwrap();
    for index in 0..62 {
        store
            .append(Input {
                document_id: format!("{index:032x}"),
                name: "old.md".into(),
                baseline: None,
                parent: None,
                source: "preserve".into(),
            })
            .unwrap();
    }
    let before = fs::read_dir(&root).unwrap().count();
    assert!(store.retain_reconciliation(input()).is_err());
    assert_eq!(fs::read_dir(&root).unwrap().count(), before);
}

#[test]
fn partial_set_reserves_missing_roles_across_restart_and_ordinary_append() {
    let root = fixture();
    let records = Recovery::open(&root)
        .unwrap()
        .retain_reconciliation(input())
        .unwrap();
    // Retain, rather than unlink, two files outside the store to model a crash
    // after the first role's durable publication. No fault injection is claimed.
    let retained = fixture();
    for record in &records[1..] {
        fs::rename(
            root.join(&record.snapshot.file),
            retained.join(&record.snapshot.file),
        )
        .unwrap();
    }
    let mut store = Recovery::open(&root).unwrap();
    assert!(store.list().unwrap().errors.is_empty());
    for index in 0..60 {
        store
            .append(Input {
                document_id: format!("{index:032x}"),
                name: "old.md".into(),
                baseline: None,
                parent: None,
                source: "preserve".into(),
            })
            .unwrap();
    }
    assert!(store
        .append(Input {
            document_id: "c".repeat(32),
            name: "overflow.md".into(),
            baseline: None,
            parent: None,
            source: "cannot consume reservation".into(),
        })
        .is_err());
    // The absent base lineage is protected as well as the existing local one.
    assert!(store
        .append(Input {
            document_id: records[1].snapshot.metadata.document_id.clone(),
            name: "note.mdx".into(),
            baseline: None,
            parent: None,
            source: "hijack".into(),
        })
        .is_err());
    assert!(store.remove(&records[0].snapshot.file).is_err());
    let completed = store.retain_reconciliation(input()).unwrap();
    assert_eq!(completed.len(), 3);
    assert!(completed.iter().all(|r| r.durable));
    assert_eq!(store.list().unwrap().snapshots.len(), 63);
}

#[test]
fn partial_set_changed_external_source_is_not_an_idempotent_retry() {
    let root = fixture();
    let records = Recovery::open(&root)
        .unwrap()
        .retain_reconciliation(input())
        .unwrap();
    let retained = fixture();
    for record in &records[1..] {
        fs::rename(
            root.join(&record.snapshot.file),
            retained.join(&record.snapshot.file),
        )
        .unwrap();
    }
    let mut store = Recovery::open(&root).unwrap();
    let mut changed = input();
    changed.external.push_str("different");
    assert!(store.retain_reconciliation(changed).is_err());
    assert_eq!(store.list().unwrap().snapshots.len(), 1);
    assert_eq!(
        store.restore(&records[0].snapshot.file).unwrap(),
        input().local
    );
}

#[test]
fn schema_one_golden_bytes_and_digest_remain_unchanged() {
    use sha2::{Digest, Sha256};
    let root = fixture();
    drop(Recovery::open(&root).unwrap());
    let bytes = include_bytes!("fixtures/schema1-recovery.pnrec");
    let hash: String = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(
        hash,
        "ede4a185638bc9fd4146512c8f290572c1b4d905c196ee0b9be2c15c017e5e41"
    );
    let file = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-00000000000000000001-072ef1c6d89a654ae147fd93410a9d7267bb545e1e0564d55d5d7ec6a8295b87.pnrec";
    fs::write(root.join(file), bytes).unwrap();
    fs::set_permissions(root.join(file), fs::Permissions::from_mode(0o600)).unwrap();
    let store = Recovery::open_readonly(&root).unwrap().unwrap();
    let (snapshot, source) = store.read_version(file).unwrap();
    assert_eq!(source.len(), 54);
    assert_eq!(snapshot.metadata.schema, 1);
    assert!(snapshot.metadata.reconciliation.is_none());
    assert_eq!(fs::read(root.join(file)).unwrap(), bytes);
}

#[test]
fn legacy_schema_rejects_an_explicit_null_extension() {
    let root = fixture();
    drop(Recovery::open(&root).unwrap());
    let golden = std::str::from_utf8(include_bytes!("fixtures/schema1-recovery.pnrec")).unwrap();
    let altered = golden.replacen(
        "\"sourceBytes\":54}",
        "\"sourceBytes\":54,\"reconciliation\":null}",
        1,
    );
    assert_ne!(altered, golden);
    let file = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-00000000000000000001-072ef1c6d89a654ae147fd93410a9d7267bb545e1e0564d55d5d7ec6a8295b87.pnrec";
    fs::write(root.join(file), altered).unwrap();
    fs::set_permissions(root.join(file), fs::Permissions::from_mode(0o600)).unwrap();
    let store = Recovery::open_readonly(&root).unwrap().unwrap();
    assert!(store.read_version(file).is_err());
    assert_eq!(store.list().unwrap().errors.len(), 1);
}

#[test]
fn damaged_legacy_record_remains_explicitly_removable() {
    let root = fixture();
    let mut store = Recovery::open(&root).unwrap();
    let record = store
        .append(Input {
            document_id: "a".repeat(32),
            name: "legacy.md".into(),
            baseline: None,
            parent: None,
            source: "legacy".into(),
        })
        .unwrap();
    let path = root.join(&record.snapshot.file);
    let mut bytes = fs::read(&path).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&path, bytes).unwrap();
    assert_eq!(store.list().unwrap().errors.len(), 1);
    store.remove(&record.snapshot.file).unwrap();
    assert!(store.list().unwrap().errors.is_empty());
}

#[test]
fn damaged_protected_role_cannot_be_removed_while_valid_siblings_bind_its_namespace() {
    let root = fixture();
    let mut store = Recovery::open(&root).unwrap();
    let records = store.retain_reconciliation(input()).unwrap();
    let path = root.join(&records[0].snapshot.file);
    let mut bytes = fs::read(&path).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&path, bytes).unwrap();
    assert!(store.remove(&records[0].snapshot.file).is_err());
    assert!(path.exists());
    assert_eq!(
        store.restore(&records[1].snapshot.file).unwrap(),
        input().base
    );
}

#[test]
fn byte_capacity_reservation_survives_restart_and_refuses_ordinary_consumption() {
    let root = fixture();
    let mut captured = input();
    captured.base = "b".repeat(500_000);
    captured.local = "l".repeat(500_000);
    captured.external = "e".repeat(500_000);
    let records = Recovery::open(&root)
        .unwrap()
        .retain_reconciliation(captured.clone())
        .unwrap();
    let retained = fixture();
    for record in &records[1..] {
        fs::rename(
            root.join(&record.snapshot.file),
            retained.join(&record.snapshot.file),
        )
        .unwrap();
    }
    let mut store = Recovery::open(&root).unwrap();
    let mut accepted = 0;
    for index in 0..16 {
        let result = store.append(Input {
            document_id: format!("{index:032x}"),
            name: "large.md".into(),
            baseline: None,
            parent: None,
            source: "x".repeat(500_000),
        });
        if result.is_err() {
            break;
        }
        accepted += 1;
    }
    assert_eq!(accepted, 12);
    let complete = store.retain_reconciliation(captured).unwrap();
    assert_eq!(complete.len(), 3);
    assert!(complete.iter().all(|r| r.durable));
    assert_eq!(store.list().unwrap().snapshots.len(), 15);
}

#[test]
fn invalid_input_refuses_before_any_publication() {
    let root = fixture();
    let mut store = Recovery::open(&root).unwrap();
    let before = fs::read_dir(&root).unwrap().count();
    let mut invalid = input();
    invalid.set_id = "../unsafe".into();
    assert!(store.retain_reconciliation(invalid).is_err());
    let mut invalid = input();
    invalid.name = "../note.md".into();
    assert!(store.retain_reconciliation(invalid).is_err());
    let mut invalid = input();
    invalid.local = "x".repeat(500_001);
    assert!(store.retain_reconciliation(invalid).is_err());
    assert_eq!(fs::read_dir(&root).unwrap().count(), before);
}

#[test]
fn readonly_discovery_handle_cannot_publish_a_reconciliation() {
    let root = fixture();
    drop(Recovery::open(&root).unwrap());
    let mut readonly = Recovery::open_readonly(&root).unwrap().unwrap();
    assert!(readonly.retain_reconciliation(input()).is_err());
    assert!(readonly.list().unwrap().snapshots.is_empty());
}
