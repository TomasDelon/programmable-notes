//! Read-only binding checks on real vault files, before any relocation authority exists.
use super::*;
use std::{fs, os::unix::fs::symlink};

struct Fixture {
    directory: PathBuf,
    root: PathBuf,
    vault: Vault,
    store: Store,
    note: Document,
    other: Document,
}

impl Fixture {
    fn new() -> Self {
        let directory = std::env::temp_dir().join(format!("pn-bindings-{}", random_id().unwrap()));
        let root = directory.join("vault");
        fs::create_dir_all(root.join("sub")).unwrap();
        let vault = Vault::select_authorized(&root).unwrap();
        let mut store = Store::default();
        let note = store
            .create_vault(&vault, "sub/a.md", "# exact\r\n")
            .unwrap();
        fs::write(root.join("other.md"), "other").unwrap();
        let other = store
            .open_vault(&vault, &["other.md".into()])
            .unwrap()
            .pop()
            .unwrap();
        Self {
            directory,
            root,
            vault,
            store,
            note,
            other,
        }
    }
    fn eligible(&self, destination: &str) -> Result<(), Error> {
        self.store.check_relocation_bindings(
            &self.vault,
            &self.note.id,
            &self.note.revision,
            destination,
        )
    }
    fn verify_unchanged(&mut self) {
        assert_eq!(
            fs::read(self.root.join(&self.note.logical_path)).unwrap(),
            self.note.source.as_bytes()
        );
        assert!(!self.root.join("next.md").exists());
        let grant = self.store.grants.get(&self.note.id).unwrap();
        assert_eq!(grant.revision, self.note.revision);
        assert_eq!(grant.logical_path, self.note.logical_path);
        assert_eq!(grant.size, self.note.source.len());
        self.store
            .save(&self.other.id, &self.other.revision, "unrelated edit")
            .unwrap();
        assert_eq!(
            fs::read(self.root.join("other.md")).unwrap(),
            b"unrelated edit"
        );
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.directory).unwrap();
    }
}

#[test]
fn relocation_bindings_require_issuing_vault_and_exact_current_revision() {
    let mut f = Fixture::new();
    assert!(f.eligible("next.md").is_ok());
    assert!(f
        .store
        .check_relocation_bindings(&f.vault, &f.other.id, &f.other.revision, "next.md")
        .is_ok());
    for invalid in [
        "sub/a.md",
        "../escape.md",
        ".git/note.md",
        "bad.txt",
        "missing/next.md",
        "other.md",
    ] {
        assert!(f.eligible(invalid).is_err());
    }
    symlink(&f.directory, f.root.join("link")).unwrap();
    assert!(f.eligible("link/next.md").is_err());
    assert!(matches!(
        f.store
            .check_relocation_bindings(&f.vault, "unknown", &f.note.revision, "next.md"),
        Err(Error::UnknownGrant)
    ));
    assert!(matches!(
        f.store
            .check_relocation_bindings(&f.vault, &f.note.id, "stale", "next.md"),
        Err(Error::StaleRevision)
    ));
    let foreign = Vault::select_authorized(&f.root).unwrap();
    assert!(f
        .store
        .check_relocation_bindings(&foreign, &f.note.id, &f.note.revision, "next.md")
        .is_err());

    let standalone_path = f.root.join("standalone.md");
    fs::write(&standalone_path, "standalone").unwrap();
    let standalone = f.store.open(&[standalone_path]).unwrap().pop().unwrap();
    let as_copy = f
        .store
        .save_as(&f.root.join("export.md"), "export")
        .unwrap();
    let folder = f.directory.join("picker");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("source.md"), "picker").unwrap();
    let picked = f.store.open_folder(&folder).unwrap().pop().unwrap();
    for doc in [standalone, as_copy, picked] {
        assert!(f
            .store
            .check_relocation_bindings(&f.vault, &doc.id, &doc.revision, "next.md")
            .is_err());
    }
    f.verify_unchanged();
}

#[test]
fn relocation_bindings_detect_duplicate_grants_across_origins_names_and_hard_links() {
    let mut f = Fixture::new();
    let duplicate = f
        .store
        .open_vault(&f.vault, std::slice::from_ref(&f.note.logical_path))
        .unwrap()
        .pop()
        .unwrap();
    assert!(f.eligible("next.md").is_err());
    f.store.close(&duplicate.id).unwrap();
    let previous = f.root.clone();
    f.root = f.directory.join("renamed-vault");
    fs::rename(previous, &f.root).unwrap();
    assert!(f.eligible("next.md").is_ok());
    let alias_vault = Vault::select_authorized(&f.root).unwrap();
    let foreign = f
        .store
        .open_vault(&alias_vault, std::slice::from_ref(&f.note.logical_path))
        .unwrap()
        .pop()
        .unwrap();
    assert!(f.eligible("next.md").is_err());
    f.store.close(&foreign.id).unwrap();
    let original = f.root.join(&f.note.logical_path);
    let standalone = f
        .store
        .open(std::slice::from_ref(&original))
        .unwrap()
        .pop()
        .unwrap();
    assert!(f.eligible("next.md").is_err());
    f.store.close(&standalone.id).unwrap();
    let link = f.root.join("alias.md");
    fs::hard_link(original, &link).unwrap();
    let alias = f.store.open(&[link]).unwrap().pop().unwrap();
    assert!(f.eligible("next.md").is_err());
    f.store.close(&alias.id).unwrap();
    assert!(f.eligible("next.md").is_ok());
    f.verify_unchanged();
}

#[test]
fn relocation_bindings_detect_missing_destination_grants_and_replaced_source_parent() {
    let mut f = Fixture::new();
    let dest = f.root.join("next.md");
    fs::write(&dest, "occupied").unwrap();
    let bound = f
        .store
        .open(std::slice::from_ref(&dest))
        .unwrap()
        .pop()
        .unwrap();
    fs::rename(dest, f.root.join("moved.md")).unwrap();
    assert!(f.eligible("next.md").is_err());
    f.store.close(&bound.id).unwrap();
    assert!(f.eligible("next.md").is_ok());
    let original = f.root.join("sub");
    let retained = f.root.join("retained");
    fs::rename(&original, &retained).unwrap();
    fs::create_dir(&original).unwrap();
    fs::hard_link(retained.join("a.md"), original.join("a.md")).unwrap();
    assert!(f.eligible("next.md").is_err());
    f.verify_unchanged();
}

#[test]
fn relocation_bindings_reject_changed_bytes_and_same_text_on_a_replaced_inode() {
    let mut f = Fixture::new();
    let path = f.root.join(&f.note.logical_path);
    fs::write(&path, "external").unwrap();
    assert!(f.eligible("next.md").is_err());
    assert_eq!(fs::read(&path).unwrap(), b"external");
    let original = f.root.join("retained.md");
    fs::rename(&path, &original).unwrap();
    fs::write(&path, &f.note.source).unwrap();
    assert!(f.eligible("next.md").is_err());
    assert_eq!(fs::read(original).unwrap(), b"external");
    f.verify_unchanged();
}

#[test]
fn pending_move_blocks_both_names_and_known_alias_across_stores_after_close() {
    let mut f = Fixture::new();
    let destination = f.root.join("next.md");
    let alias = f.root.join("linked.md");
    let mut second = Store::default();
    let pending = second.prepare_save_as(&destination).unwrap();
    let old_alias = second
        .open(&[f.root.join("sub/a.md")])
        .unwrap()
        .pop()
        .unwrap();
    let move_id = f
        .store
        .reserve_relocation(&f.vault, &f.note.id, &f.note.revision, "next.md")
        .unwrap();
    assert!(second.observe(&old_alias.id, &old_alias.revision).is_err());
    assert!(matches!(
        f.store.observe(&f.other.id, &f.other.revision).unwrap(),
        Observation::Unchanged { .. }
    ));
    fs::hard_link(f.root.join("sub/a.md"), &alias).unwrap();
    assert!(f
        .store
        .save(&f.note.id, &f.note.revision, "ignored")
        .is_err());
    assert!(second
        .save(&old_alias.id, &old_alias.revision, "ignored")
        .is_err());
    assert!(second.reopen(&old_alias.id, &old_alias.revision).is_err());
    f.store.close(&f.note.id).unwrap();
    assert!(second.open(&[alias]).is_err());
    assert!(second.prepare_save_as(&destination).is_err());
    assert!(second.commit_save_as(pending, "ignored").is_err());
    let fresh_vault = Vault::select_authorized(&f.root).unwrap();
    assert!(second
        .create_vault(&fresh_vault, "next.md", "ignored")
        .is_err());
    assert!(fresh_vault.create_directory("next.md").is_err());
    assert!(matches!(
        fresh_vault.conflict_copy(1, "next.md", "ignored", CopyAction::Publish),
        CopyOutcome::Refused { .. }
    ));
    second
        .save_as(&f.root.join("rescue.md"), "rescued")
        .unwrap();
    f.store
        .save(&f.other.id, &f.other.revision, "unrelated edit")
        .unwrap();
    assert_eq!(
        fs::read_to_string(f.root.join("sub/a.md")).unwrap(),
        f.note.source
    );
    assert!(!destination.exists());
    assert_eq!(
        fs::read_to_string(f.root.join("rescue.md")).unwrap(),
        "rescued"
    );
    assert!(second.prepare_save_as(&destination).is_err());
    move_id.release_confirmed().unwrap();
    assert!(second.prepare_save_as(&destination).is_ok());
}
