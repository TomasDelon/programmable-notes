#![cfg(target_os = "linux")]
use native_documents::{Vault, INVENTORY_PAGE_WORK, MAX_INVENTORY_PAGES};
use std::{
    fs,
    os::unix::fs::symlink,
    path::{Path, PathBuf},
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "pn-inventory-pages-{}",
            native_documents::new_vault_session_token().unwrap()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn file(&self, name: &str) {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"Source payload must not be read").unwrap();
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn descriptors(root: &Path) -> usize {
    fs::read_dir("/proc/self/fd")
        .unwrap()
        .filter_map(Result::ok)
        .filter_map(|entry| fs::read_link(entry.path()).ok())
        .filter(|path| path.starts_with(root))
        .count()
}

#[test]
fn genuinely_bounded_pages_complete_large_inventory_without_source_loading() {
    let f = Fixture::new();
    for n in 0..700 {
        f.file(&format!("{n}.MdX"));
    }
    let vault = Vault::select_authorized(&f.0).unwrap();
    let baseline = descriptors(&f.0);
    let mut sweep = vault.begin_inventory().unwrap();
    let mut rows = Vec::new();
    let mut pages = 0;
    loop {
        let page = sweep.advance().unwrap();
        pages += 1;
        assert!(page.work > 0 && page.work <= INVENTORY_PAGE_WORK);
        assert!(page.entries.len() <= INVENTORY_PAGE_WORK);
        assert!(page.visited <= 4096);
        rows.extend(page.entries);
        assert!(pages <= MAX_INVENTORY_PAGES);
        if page.complete {
            break;
        }
    }
    assert!(
        pages > 2,
        "A full scan sliced after completion is not work paging"
    );
    assert_eq!(rows.len(), 700);
    rows.sort_by(|a, b| a.logical_path.cmp(&b.logical_path));
    rows.dedup_by(|a, b| a.logical_path == b.logical_path);
    assert_eq!(rows.len(), 700);
    drop(sweep);
    assert_eq!(descriptors(&f.0), baseline);
}

#[test]
fn unsupported_entries_consume_work_and_empty_pages_do_not_mean_completion() {
    let f = Fixture::new();
    for n in 0..4096 {
        f.file(&format!("{n}.txt"));
    }
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut sweep = vault.begin_inventory().unwrap();
    let mut pages = 0;
    loop {
        let page = sweep.advance().unwrap();
        pages += 1;
        assert!(page.entries.is_empty());
        assert!(page.work <= INVENTORY_PAGE_WORK);
        assert!(pages <= MAX_INVENTORY_PAGES);
        if page.complete {
            assert_eq!(page.visited, 4096);
            break;
        }
    }
    assert!(pages > 2);
}

#[test]
fn overall_entry_limit_is_a_refusal_not_a_truncated_terminal_page() {
    let f = Fixture::new();
    for n in 0..4097 {
        f.file(&format!("{n}.txt"));
    }
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut sweep = vault.begin_inventory().unwrap();
    for _ in 0..MAX_INVENTORY_PAGES {
        match sweep.advance() {
            Err(_) => return,
            Ok(page) => assert!(
                !page.complete,
                "Over-budget sweep must never be published complete"
            ),
        }
    }
    panic!("Overall limit must fail in bounded pages");
}

#[test]
fn membership_change_after_a_page_invalidates_the_entire_sweep() {
    let f = Fixture::new();
    for n in 0..700 {
        f.file(&format!("nested/{n}.md"));
    }
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut sweep = vault.begin_inventory().unwrap();
    assert!(!sweep.advance().unwrap().complete);
    f.file("nested/new.md");
    for _ in 0..MAX_INVENTORY_PAGES {
        match sweep.advance() {
            Err(_) => return,
            Ok(page) => assert!(!page.complete),
        }
    }
    panic!("Changed membership cannot complete the old sweep");
}

#[test]
fn replacement_during_walk_is_rejected_and_reauthorization_label_never_retargets_root() {
    let f = Fixture::new();
    for n in 0..700 {
        f.file(&format!("selected/nested/{n}.md"));
    }
    let vault = Vault::select_authorized(&f.0.join("selected")).unwrap();
    let mut sweep = vault.begin_inventory().unwrap();
    assert!(!sweep.advance().unwrap().complete);
    fs::rename(f.0.join("selected/nested"), f.0.join("selected/retained")).unwrap();
    f.file("selected/nested/replacement.md");
    assert!(sweep.advance().is_err());
    drop(sweep);
    fs::rename(f.0.join("selected"), f.0.join("moved")).unwrap();
    f.file("selected/foreign.md");
    let rows = vault.inventory().unwrap();
    assert!(!rows.iter().any(|row| row.logical_path == "foreign.md"));
    assert!(rows
        .iter()
        .any(|row| row.logical_path == "nested/replacement.md"));
}

#[test]
fn symlinks_are_not_hidden_by_excluded_names_or_unsupported_extensions() {
    for name in [".git", "alias.txt"] {
        let f = Fixture::new();
        symlink("absent", f.0.join(name)).unwrap();
        let vault = Vault::select_authorized(&f.0).unwrap();
        let mut sweep = vault.begin_inventory().unwrap();
        assert!(sweep.advance().is_err());
    }
}

#[test]
fn abandoning_a_partial_deep_walk_releases_all_retained_streams() {
    fn require_send<T: Send>() {}
    require_send::<native_documents::InventorySweep>();
    let f = Fixture::new();
    let prefix = "d/".repeat(16);
    for n in 0..700 {
        f.file(&format!("{prefix}{n}.md"));
    }
    let vault = Vault::select_authorized(&f.0).unwrap();
    let baseline = descriptors(&f.0);
    let mut sweep = vault.begin_inventory().unwrap();
    assert!(!sweep.advance().unwrap().complete);
    assert!(descriptors(&f.0) <= baseline + 36);
    drop(sweep);
    assert_eq!(descriptors(&f.0), baseline);
}

#[test]
fn deepest_dense_directory_fixture_finishes_within_the_derived_page_cap() {
    let f = Fixture::new();
    let prefix = "d/".repeat(15);
    fs::create_dir_all(f.0.join(&prefix)).unwrap();
    for n in 0..4081 {
        fs::create_dir(f.0.join(format!("{prefix}{n}"))).unwrap();
    }
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut sweep = vault.begin_inventory().unwrap();
    let mut pages = 0;
    loop {
        let page = sweep.advance().unwrap();
        pages += 1;
        assert!(page.work > 0 && page.work <= INVENTORY_PAGE_WORK);
        assert!(page.entries.is_empty());
        assert!(pages <= MAX_INVENTORY_PAGES);
        if page.complete {
            assert_eq!(page.visited, 4096);
            break;
        }
    }
    assert!(
        pages >= 360,
        "Fixture must exercise the final-verification bound, got {pages}"
    );
}

#[test]
fn unreadable_source_payloads_are_not_read_but_unreadable_subtrees_refuse_the_sweep() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fixture::new();
    for n in 0..300 {
        f.file(&format!("{n}.md"));
        fs::set_permissions(f.0.join(format!("{n}.md")), fs::Permissions::from_mode(0)).unwrap();
    }
    assert_eq!(
        fs::read(f.0.join("0.md")).unwrap_err().kind(),
        std::io::ErrorKind::PermissionDenied
    );
    let vault = Vault::select_authorized(&f.0).unwrap();
    assert_eq!(vault.inventory().unwrap().len(), 300);
    let locked = f.0.join("locked");
    fs::create_dir(&locked).unwrap();
    struct Restore(PathBuf);
    impl Drop for Restore {
        fn drop(&mut self) {
            fs::set_permissions(&self.0, fs::Permissions::from_mode(0o700)).unwrap();
        }
    }
    let _restore = Restore(locked.clone());
    fs::set_permissions(&locked, fs::Permissions::from_mode(0)).unwrap();
    assert!(vault.inventory().is_err());
}

#[test]
fn paging_preserves_unsafe_path_and_depth_refusals() {
    let f = Fixture::new();
    f.file("back\\slash.md");
    let vault = Vault::select_authorized(&f.0).unwrap();
    assert!(vault.inventory().is_err());
    let deep = Fixture::new();
    deep.file(&format!("{}leaf.md", "d/".repeat(17)));
    let vault = Vault::select_authorized(&deep.0).unwrap();
    assert!(vault.inventory().is_err());
}
