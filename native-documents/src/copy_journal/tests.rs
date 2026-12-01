use super::*;
use crate::{CopyContents, CopyOutcome, Vault};
use std::{
    fs::{self, Permissions},
    os::unix::fs::PermissionsExt,
    path::PathBuf,
};
const LIVE: &str = "11111111111111111111111111111111";
const SOURCE: &str = "\u{feff}# Local\r\n<Exact />\0\n";
struct Fixture {
    dir: PathBuf,
    notes: PathBuf,
    private: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let dir =
            std::env::temp_dir().join(format!("pn-copy-journal-{}", crate::random_id().unwrap()));
        let notes = dir.join("notes");
        fs::create_dir_all(&notes).unwrap();
        let state = dir.join("state");
        fs::create_dir(&state).unwrap();
        fs::set_permissions(&state, Permissions::from_mode(0o700)).unwrap();
        let private = state;
        Self {
            dir,
            notes,
            private,
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.dir).unwrap();
    }
}

#[test]
fn dropping_a_copy_journal_releases_the_lock_while_an_inherited_descriptor_remains() {
    let f = Fixture::new();
    let journal = CopyJournal::open(&f.private).unwrap();
    // Between fork and exec, the child can still share this open file description.
    let inherited = journal.directory.try_clone().unwrap();
    assert!(matches!(
        CopyJournal::open_readonly(&f.private),
        Err(JournalError::Io(error)) if error.kind() == std::io::ErrorKind::WouldBlock
    ));
    drop(journal);
    let read = CopyJournal::open_readonly(&f.private).unwrap().unwrap();
    let inherited_read = read.directory.try_clone().unwrap();
    drop(read);
    assert!(CopyJournal::open(&f.private).is_ok());
    drop((inherited, inherited_read));
}

#[test]
fn copy_journal_restart_requires_inspection_after_fresh_authorization_and_retains_exact_source() {
    let f = Fixture::new();
    assert!(CopyJournal::open_readonly(&f.private).unwrap().is_none());
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let mut journal = CopyJournal::open(&f.private).unwrap();
    assert_eq!(
        journal.publish(&vault, LIVE, 1, "copy.md", SOURCE).unwrap(),
        CopyOutcome::Created {
            durability_warning: false
        }
    );
    let id = attempt_id(LIVE, 1).unwrap();
    drop(vault);
    drop(journal);
    let detached = f.dir.join("renamed");
    fs::rename(&f.notes, &detached).unwrap();
    fs::create_dir(&f.notes).unwrap();
    fs::write(f.notes.join("copy.md"), "decoy").unwrap();
    let wrong = Vault::select_authorized(&f.notes).unwrap();
    let right = Vault::select_authorized(&detached).unwrap();
    let mut journal = CopyJournal::open(&f.private).unwrap();
    assert!(journal.pending(&wrong).unwrap().is_empty());
    assert!(journal.inspect(&wrong, &id).is_err());
    assert_eq!(journal.pending(&right).unwrap()[0].attempt_id, id);
    assert!(journal.acknowledge(&right, &id).is_err());
    fs::write(detached.join("copy.md"), "external").unwrap();
    let recovered = journal.inspect(&right, &id).unwrap();
    assert_eq!(recovered.contents, CopyContents::Different);
    assert_eq!(recovered.source, SOURCE);
    assert_eq!(journal.pending(&right).unwrap().len(), 1);
    drop(journal);
    // Acknowledge only after the live user received and kept this exact retained text.
    let mut journal = CopyJournal::open(&f.private).unwrap();
    journal.acknowledge(&right, &id).unwrap();
    assert!(journal.pending(&right).unwrap().is_empty());
    assert_eq!(fs::read(detached.join("copy.md")).unwrap(), b"external");
    assert_eq!(fs::read(f.notes.join("copy.md")).unwrap(), b"decoy");
}

thread_local! {
    static FAULT:std::cell::Cell<Option<&'static str>>=const{std::cell::Cell::new(None)};
}
pub(super) fn interrupt(point: &'static str) -> Result<(), JournalError> {
    if FAULT.get() == Some(point) {
        FAULT.set(None);
        return Err(JournalError::Unavailable);
    }
    Ok(())
}

#[test]
fn copy_journal_armed_and_postpublication_interruptions_survive_restart_without_replay() {
    for (point, expected) in [
        ("armed", CopyContents::Absent),
        ("published", CopyContents::Match),
    ] {
        let f = Fixture::new();
        let vault = Vault::select_authorized(&f.notes).unwrap();
        let mut journal = CopyJournal::open(&f.private).unwrap();
        FAULT.set(Some(point));
        assert!(journal.publish(&vault, LIVE, 1, "copy.md", SOURCE).is_err());
        assert_eq!(
            journal.publish(&vault, LIVE, 1, "copy.md", SOURCE).unwrap(),
            CopyOutcome::Uncertain
        );
        drop(journal);
        drop(vault);
        let vault = Vault::select_authorized(&f.notes).unwrap();
        let mut journal = CopyJournal::open(&f.private).unwrap();
        let entries = journal.pending(&vault).unwrap();
        assert_eq!(entries.len(), 1);
        let entry = journal.inspect(&vault, &entries[0].attempt_id).unwrap();
        assert_eq!(entry.contents, expected);
        assert_eq!(entry.source, SOURCE);
        if expected == CopyContents::Absent {
            fs::write(f.notes.join("copy.md"), "external").unwrap();
            assert!(journal.acknowledge(&vault, &entry.attempt_id).is_err());
            assert_eq!(
                journal.inspect(&vault, &entry.attempt_id).unwrap().contents,
                CopyContents::Different
            );
        }
        journal.acknowledge(&vault, &entry.attempt_id).unwrap();
        journal.acknowledge(&vault, &entry.attempt_id).unwrap();
        assert_eq!(journal.pending(&vault).unwrap().len(), 0);
        assert_eq!(
            fs::read(f.notes.join("copy.md")).unwrap(),
            if point == "armed" {
                b"external".as_slice()
            } else {
                SOURCE.as_bytes()
            }
        );
    }
}

#[test]
fn copy_journal_retains_refusal_and_private_source_without_reading_occupant_after_restart() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    fs::create_dir(f.notes.join("occupied.md")).unwrap();
    let mut journal = CopyJournal::open(&f.private).unwrap();
    assert!(matches!(
        journal
            .publish(&vault, LIVE, 1, "occupied.md", SOURCE)
            .unwrap(),
        CopyOutcome::Refused { .. }
    ));
    drop(vault);
    drop(journal);
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let mut journal = CopyJournal::open(&f.private).unwrap();
    let id = attempt_id(LIVE, 1).unwrap();
    assert!(journal.acknowledge(&vault, &id).is_err());
    let recovered = journal.inspect(&vault, &id).unwrap();
    assert_eq!(recovered.contents, CopyContents::Refused);
    assert_eq!(recovered.source, SOURCE);
    journal.acknowledge(&vault, &id).unwrap();
    assert!(f.notes.join("occupied.md").is_dir());
    let new_scope = "22222222222222222222222222222222";
    assert_eq!(
        journal
            .publish(&vault, new_scope, 1, "unused.md", SOURCE)
            .unwrap(),
        CopyOutcome::Created {
            durability_warning: false
        }
    );
    journal
        .acknowledge(&vault, &attempt_id(new_scope, 1).unwrap())
        .unwrap();
    assert!(journal.pending(&vault).unwrap().is_empty());
}

#[test]
fn copy_journal_inspection_tombstones_early_and_acknowledged_attempts_are_never_replayed() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let mut journal = CopyJournal::open(&f.private).unwrap();
    let id = attempt_id(LIVE, 1).unwrap();
    assert!(journal.acknowledge(&vault, &id).is_err());
    assert_eq!(
        journal
            .inspect_live(&vault, LIVE, 1, "new.md", SOURCE)
            .unwrap(),
        CopyOutcome::Inspected {
            contents: CopyContents::NotDispatched
        }
    );
    journal.acknowledge(&vault, &id).unwrap();
    assert_eq!(
        journal.publish(&vault, LIVE, 1, "new.md", SOURCE).unwrap(),
        CopyOutcome::Uncertain
    );
    assert!(!f.notes.join("new.md").exists());
    assert!(journal.pending(&vault).unwrap().is_empty());
    let next = attempt_id(LIVE, 2).unwrap();
    assert_eq!(
        journal.publish(&vault, LIVE, 2, "new.md", SOURCE).unwrap(),
        CopyOutcome::Created {
            durability_warning: false
        }
    );
    journal.acknowledge(&vault, &next).unwrap();
    journal.acknowledge(&vault, &next).unwrap();
    fs::rename(f.notes.join("new.md"), f.notes.join("moved.md")).unwrap();
    assert_eq!(
        journal.publish(&vault, LIVE, 2, "new.md", SOURCE).unwrap(),
        CopyOutcome::Uncertain
    );
    assert_eq!(
        journal
            .inspect_live(&vault, LIVE, 2, "new.md", SOURCE)
            .unwrap(),
        CopyOutcome::Inspected {
            contents: CopyContents::Absent
        }
    );
    assert!(!f.notes.join("new.md").exists());
    assert!(journal.pending(&vault).unwrap().is_empty());
}

#[test]
fn copy_journal_refuses_changed_parent_corrupt_records_and_unverified_retirement() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let mut journal = CopyJournal::open(&f.private).unwrap();
    fs::create_dir(f.notes.join("folder")).unwrap();
    assert_eq!(
        journal
            .publish(&vault, LIVE, 1, "folder/copy.md", SOURCE)
            .unwrap(),
        CopyOutcome::Created {
            durability_warning: false
        }
    );
    drop(vault);
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let id = attempt_id(LIVE, 1).unwrap();
    fs::rename(f.notes.join("folder"), f.notes.join("moved")).unwrap();
    fs::create_dir(f.notes.join("folder")).unwrap();
    fs::write(f.notes.join("folder/copy.md"), SOURCE).unwrap();
    assert_eq!(
        journal.inspect(&vault, &id).unwrap().contents,
        CopyContents::Unavailable
    );
    assert!(journal.acknowledge(&vault, &id).is_err());
    let path = f
        .private
        .join("conflict-copies-v1")
        .join(format!("{id}.intent"));
    let bytes = fs::read(&path).unwrap();
    assert!(bytes.ends_with(SOURCE.as_bytes()));
    let mut corrupt = bytes;
    *corrupt.last_mut().unwrap() ^= 1;
    fs::write(&path, &corrupt).unwrap();
    assert!(journal.inspect(&vault, &id).is_err());
    assert!(journal.acknowledge(&vault, &id).is_err());
    assert_eq!(fs::read(path).unwrap(), corrupt);
    assert_eq!(
        fs::read(f.notes.join("moved/copy.md")).unwrap(),
        SOURCE.as_bytes()
    );
}

#[test]
fn copy_journal_preflight_refusal_survives_changed_conditions_and_missing_store_inspection_acks() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let p = "missing/copy.md";
    assert_eq!(
        CopyJournal::inspect_without_journal(&vault, LIVE, 1, p, SOURCE).unwrap(),
        CopyOutcome::Inspected {
            contents: CopyContents::NotDispatched
        }
    );
    assert!(CopyJournal::open_readonly(&f.private).unwrap().is_none());
    let mut j = CopyJournal::open(&f.private).unwrap();
    j.acknowledge(&vault, &attempt_id(LIVE, 1).unwrap())
        .unwrap();
    assert!(matches!(
        j.publish(&vault, LIVE, 2, p, SOURCE).unwrap(),
        CopyOutcome::Refused { .. }
    ));
    assert_eq!(
        j.inspect_live(&vault, LIVE, 2, p, "other").unwrap(),
        CopyOutcome::Uncertain
    );
    assert_eq!(
        j.inspect_live(&vault, LIVE, 2, p, SOURCE).unwrap(),
        CopyOutcome::Inspected {
            contents: CopyContents::Refused
        }
    );
    j.acknowledge(&vault, &attempt_id(LIVE, 2).unwrap())
        .unwrap();
    fs::create_dir(f.notes.join("missing")).unwrap();
    assert_eq!(
        j.publish(&vault, LIVE, 2, p, SOURCE).unwrap(),
        CopyOutcome::Uncertain
    );
    assert!(!f.notes.join(p).exists());
}

#[test]
fn copy_journal_staged_attempt_is_rescuable_before_dispatch() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let mut j = CopyJournal::open(&f.private).unwrap();
    FAULT.set(Some("staged"));
    assert!(j.publish(&vault, LIVE, 1, "copy.md", SOURCE).is_err());
    drop(vault);
    drop(j);
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let mut j = CopyJournal::open(&f.private).unwrap();
    let id = attempt_id(LIVE, 1).unwrap();
    assert_eq!(j.pending(&vault).unwrap()[0].attempt_id, id);
    let recovered = j.inspect(&vault, &id).unwrap();
    assert_eq!(recovered.contents, CopyContents::NotDispatched);
    assert_eq!(recovered.source, SOURCE);
    j.acknowledge(&vault, &id).unwrap();
    assert!(j.pending(&vault).unwrap().is_empty());
    assert!(!f.notes.join("copy.md").exists());
}

#[test]
fn copy_journal_equal_inodes_with_other_export_generations_never_authorize_text_or_endpoint() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let mut j = CopyJournal::open(&f.private).unwrap();
    j.publish(&vault, LIVE, 1, "copy.md", SOURCE).unwrap();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let id = attempt_id(LIVE, 1).unwrap();
    let name = format!("{id}.intent");
    let path = f.private.join("conflict-copies-v1").join(&name);
    let entry = j.entry(&id, &[name]).unwrap().unwrap();
    let mut changed = entry.header.clone();
    changed.root.handle[0] ^= 1;
    fs::write(&path, changed.encode(SOURCE).unwrap()).unwrap();
    assert!(j.pending(&vault).unwrap().is_empty());
    assert!(j.inspect(&vault, &id).is_err());
    assert!(j.acknowledge(&vault, &id).is_err());
    let mut changed = entry.header;
    changed.parent.handle[0] ^= 1;
    fs::write(&path, changed.encode(SOURCE).unwrap()).unwrap();
    let recovered = j.inspect(&vault, &id).unwrap();
    assert_eq!(recovered.contents, CopyContents::Unavailable);
    assert_eq!(recovered.source, SOURCE);
    assert!(j.acknowledge(&vault, &id).is_err());
}

#[test]
fn copy_journal_acknowledged_prepublication_fault_cannot_rearm_live_sequence() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    let mut j = CopyJournal::open(&f.private).unwrap();
    FAULT.set(Some("armed"));
    assert!(j.publish(&vault, LIVE, 1, "copy.md", SOURCE).is_err());
    let id = attempt_id(LIVE, 1).unwrap();
    assert_eq!(
        j.inspect(&vault, &id).unwrap().contents,
        CopyContents::Absent
    );
    j.acknowledge(&vault, &id).unwrap();
    assert_eq!(
        j.publish(&vault, LIVE, 1, "copy.md", SOURCE).unwrap(),
        CopyOutcome::Uncertain
    );
    assert!(!f.notes.join("copy.md").exists());
}

#[test]
fn copy_journal_recovery_after_process_exit_without_running_destructors() {
    const FIXTURE: &str = "PN_COPY_JOURNAL_CHILD_FIXTURE";
    if let Some(root) = std::env::var_os(FIXTURE) {
        let root = PathBuf::from(root);
        let vault = Vault::select_authorized(&root.join("notes")).unwrap();
        let mut j = CopyJournal::open(&root.join("state")).unwrap();
        FAULT.set(Some("published"));
        assert!(j.publish(&vault, LIVE, 1, "copy.md", SOURCE).is_err());
        std::process::exit(93);
    }
    let f = Fixture::new();
    let exit=std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact","copy_journal::tests::copy_journal_recovery_after_process_exit_without_running_destructors"])
        .env(FIXTURE,&f.dir).status().unwrap();
    assert_eq!(exit.code(), Some(93));
    let v = Vault::select_authorized(&f.notes).unwrap();
    let mut j = CopyJournal::open(&f.private).unwrap();
    let id = attempt_id(LIVE, 1).unwrap();
    assert!(j.acknowledge(&v, &id).is_err());
    let record = j.inspect(&v, &id).unwrap();
    assert_eq!(record.source, SOURCE);
    assert_eq!(record.contents, CopyContents::Match);
    j.acknowledge(&v, &id).unwrap();
    assert_eq!(
        fs::read(f.notes.join("copy.md")).unwrap(),
        SOURCE.as_bytes()
    );
}

#[test]
fn copy_journal_missing_refusal_attribute_never_degrades_to_occupant_observation() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.notes).unwrap();
    fs::write(f.notes.join("copy.md"), SOURCE).unwrap();
    let mut j = CopyJournal::open(&f.private).unwrap();
    assert!(matches!(
        j.publish(&vault, LIVE, 1, "copy.md", SOURCE).unwrap(),
        CopyOutcome::Refused { .. }
    ));
    let id = attempt_id(LIVE, 1).unwrap();
    let name = format!("{id}.intent");
    let entry = j.entry(&id, &[name]).unwrap().unwrap();
    assert!(entry.refused);
    assert_eq!(
        unsafe { libc::fremovexattr(entry.file.as_raw_fd(), c"user.pn_copy_refused".as_ptr()) },
        0
    );
    assert!(j.inspect(&vault, &id).is_err());
    assert!(j.acknowledge(&vault, &id).is_err());
    assert_eq!(
        fs::read(f.notes.join("copy.md")).unwrap(),
        SOURCE.as_bytes()
    );
}

#[test]
fn copy_journal_destination_resync_failure_retains_matching_source_for_retry() {
    let f = Fixture::new();
    let v = Vault::select_authorized(&f.notes).unwrap();
    let mut j = CopyJournal::open(&f.private).unwrap();
    j.publish(&v, LIVE, 1, "copy.md", SOURCE).unwrap();
    let fresh = Vault::select_authorized(&f.notes).unwrap();
    let id = attempt_id(LIVE, 1).unwrap();
    assert_eq!(
        j.inspect(&fresh, &id).unwrap().contents,
        CopyContents::Match
    );
    FAULT.set(Some("resync"));
    assert!(j.acknowledge(&fresh, &id).is_err());
    assert_eq!(j.inspect(&fresh, &id).unwrap().source, SOURCE);
    j.acknowledge(&fresh, &id).unwrap();
    assert!(j.pending(&fresh).unwrap().is_empty());
}
