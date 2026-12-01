#![cfg(target_os = "linux")]
use native_documents::{Store, Vault, INVENTORY_PAGE_WORK, MAX_INVENTORY_PAGES};
use serde_json::{json, Value};
use std::{collections::HashSet, ffi::OsString, fs, os::unix::ffi::OsStringExt, path::PathBuf};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "pn-directory-metadata-{}",
            native_documents::new_vault_session_token().unwrap()
        ));
        fs::create_dir(&root).unwrap();
        eprintln!("DIRECTORY_METADATA_FIXTURE={}", root.display());
        Self(root)
    }
}
fn descriptors(root: &std::path::Path) -> usize {
    fs::read_dir("/proc/self/fd")
        .unwrap()
        .filter_map(Result::ok)
        .filter_map(|entry| fs::read_link(entry.path()).ok())
        .filter(|path| path.starts_with(root))
        .count()
}
fn collect(vault: &Vault) -> (Vec<Value>, usize) {
    let mut sweep = vault.begin_inventory().unwrap();
    let mut rows = Vec::new();
    let mut paths = HashSet::new();
    for _ in 0..MAX_INVENTORY_PAGES {
        let page = sweep.advance().unwrap();
        assert!(page.work > 0 && page.work <= INVENTORY_PAGE_WORK);
        assert!(page.entries.len() <= INVENTORY_PAGE_WORK);
        assert!(page.visited <= 4096);
        for row in page.entries {
            assert!(
                paths.insert(row.logical_path.clone()),
                "Cross-kind duplicate"
            );
            rows.push(serde_json::to_value(row).unwrap());
        }
        if page.complete {
            rows.sort_by(|a, b| a["logicalPath"].as_str().cmp(&b["logicalPath"].as_str()));
            return (rows, page.visited);
        }
    }
    panic!("Directory metadata must complete within existing finite page budget");
}

#[test]
fn closed_directory_and_file_rows_include_empty_nested_folders_but_not_reserved_subtrees() {
    let f = Fixture::new();
    fs::create_dir_all(f.0.join("folder/empty")).unwrap();
    fs::write(f.0.join("folder/Note.MdX"), b"source").unwrap();
    for name in [".git", "node_modules", ".programmable-notes"] {
        fs::create_dir_all(f.0.join(format!("{name}/hidden"))).unwrap();
        fs::write(f.0.join(format!("{name}/hidden/no.md")), b"hidden").unwrap();
    }
    let (rows, visited) = collect(&Vault::select_authorized(&f.0).unwrap());
    assert_eq!(
        visited, 6,
        "Excluded directory itself consumes visited work"
    );
    assert_eq!(
        rows,
        vec![
            json!({"kind":"directory", "logicalPath":"folder"}),
            json!({"kind":"file", "logicalPath":"folder/Note.MdX", "bytes":6}),
            json!({"kind":"directory", "logicalPath":"folder/empty"}),
        ]
    );
}

#[test]
fn all_4096_empty_directory_rows_complete_without_source_capacity_or_duplicate_rows() {
    let f = Fixture::new();
    for n in 0..4096 {
        fs::create_dir(f.0.join(format!("d{n:04}"))).unwrap();
    }
    let vault = Vault::select_authorized(&f.0).unwrap();
    let baseline = descriptors(&f.0);
    assert_eq!(baseline, 1);
    let (rows, visited) = collect(&vault);
    assert_eq!(
        descriptors(&f.0),
        baseline,
        "Completed directory sweep releases every temporary descriptor"
    );
    assert_eq!(visited, 4096);
    assert_eq!(rows.len(), 4096);
    assert!(rows
        .iter()
        .all(|row| row["kind"] == "directory" && row.get("bytes").is_none()));
    assert!(Store::default().open_folder(&f.0).unwrap().is_empty());
    fs::create_dir(f.0.join("overflow")).unwrap();
    assert!(
        vault.inventory().is_err(),
        "Never silently truncate directories"
    );
    assert_eq!(
        descriptors(&f.0),
        baseline,
        "Failed directory sweep releases every temporary descriptor"
    );
    drop(vault);
    assert_eq!(descriptors(&f.0), 0);
}

#[test]
fn directory_metadata_obeys_depth_and_does_not_consume_legacy_source_capacity() {
    let f = Fixture::new();
    fs::create_dir_all(f.0.join("d/".repeat(16))).unwrap();
    for n in 0..64 {
        fs::create_dir(f.0.join(format!("empty{n}"))).unwrap();
    }
    fs::write(f.0.join("note.md"), b"exact source").unwrap();
    let vault = Vault::select_authorized(&f.0).unwrap();
    let (rows, visited) = collect(&vault);
    assert_eq!((rows.len(), visited), (81, 81));
    let docs = Store::default().open_folder(&f.0).unwrap();
    assert_eq!(docs.len(), 1);
    assert_eq!(docs[0].source, "exact source");
    fs::create_dir(f.0.join("d/".repeat(17))).unwrap();
    assert!(vault.inventory().is_err());
}

#[test]
fn non_utf8_or_unsupported_directory_labels_refuse_the_whole_candidate() {
    for name in [
        OsString::from_vec(b"bad-\xff".to_vec()),
        OsString::from("back\\slash"),
    ] {
        let f = Fixture::new();
        fs::write(f.0.join("valid.md"), b"must not publish partial inventory").unwrap();
        fs::create_dir(f.0.join(name)).unwrap();
        assert!(Vault::select_authorized(&f.0).unwrap().inventory().is_err());
    }
}

#[test]
fn directory_paths_retain_existing_4096_byte_boundary() {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };
    let f = Fixture::new();
    let mut parent = fs::File::open(&f.0).unwrap();
    let name = CString::new("x".repeat(255)).unwrap();
    for _ in 0..16 {
        assert_eq!(
            unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) },
            0
        );
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
            )
        };
        assert!(fd >= 0);
        parent = unsafe { fs::File::from_raw_fd(fd) };
    }
    let vault = Vault::select_authorized(&f.0).unwrap();
    assert_eq!(
        collect(&vault).0.len(),
        16,
        "4095-byte directory path is representable"
    );
    // The seventeenth directory violates both existing depth and byte bounds.
    assert_eq!(
        unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) },
        0
    );
    assert!(vault
        .inventory()
        .unwrap_err()
        .to_string()
        .contains("4096 byte"));
}
