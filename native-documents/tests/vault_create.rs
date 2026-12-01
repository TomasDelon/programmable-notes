#![cfg(target_os = "linux")]
use native_documents::{Error, Store, Vault, MAX_SOURCE_BYTES};
use std::{
    fs,
    io::{ErrorKind, Read},
    os::{
        fd::FromRawFd,
        unix::fs::{symlink, PermissionsExt},
    },
    path::{Path, PathBuf},
    sync::{Arc, Barrier},
    thread,
};
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let mut id = [0; 16];
        getrandom::fill(&mut id).unwrap();
        let path = PathBuf::from("/tmp").join(format!(
            "pn-vault-create-{}",
            id.iter().map(|b| format!("{b:02x}")).collect::<String>()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn file(&self, path: &str, bytes: impl AsRef<[u8]>) -> PathBuf {
        let path = self.0.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        path
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn fds(root: &Path) -> usize {
    fs::read_dir("/proc/self/fd")
        .unwrap()
        .filter_map(Result::ok)
        .filter_map(|entry| fs::read_link(entry.path()).ok())
        .filter(|path| path.starts_with(root))
        .count()
}
struct Watch(fs::File);
impl Watch {
    fn new(path: &Path, mask: u32) -> Self {
        let fd = unsafe { libc::inotify_init1(libc::IN_CLOEXEC | libc::IN_NONBLOCK) };
        assert!(fd >= 0);
        let file = unsafe { fs::File::from_raw_fd(fd) };
        let name = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()).unwrap();
        assert!(unsafe { libc::inotify_add_watch(fd, name.as_ptr(), mask) } >= 0);
        Self(file)
    }
    fn empty(&mut self) {
        assert_eq!(
            self.0.read(&mut [0; 4096]).unwrap_err().kind(),
            ErrorKind::WouldBlock
        );
    }
    fn observed(&mut self) {
        assert!(self.0.read(&mut [0; 4096]).unwrap() > 0);
    }
}
fn entries(path: &Path) -> Vec<String> {
    let mut names = fs::read_dir(path)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    names.sort();
    names
}

// Catches losing exact source/logical path, wrong new-file mode or missing follow-up authority.
#[test]
fn creates_nested_exact_source_with_private_mode_and_save_reopen_cas() {
    let f = Fixture::new();
    fs::create_dir(f.0.join("notes")).unwrap();
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut store = Store::default();
    let raw = "\u{feff}import React from 'react'\r\n{/* opaque 😀 */}\n<Component x={{v:'É'}} />\r\n$unfinished\n<Broken";
    let doc = store.create_vault(&vault, "notes/Note.MdX", raw).unwrap();
    assert_eq!(doc.logical_path, "notes/Note.MdX");
    assert_eq!(doc.name, "Note.MdX");
    assert_eq!(doc.source, raw);
    assert!(!doc.id.is_empty());
    assert!(!doc.revision.is_empty());
    assert!(!doc.durability_warning);
    let path = f.0.join("notes/Note.MdX");
    assert_eq!(fs::read(&path).unwrap(), raw.as_bytes());
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let next = format!("{raw}\r\nnext");
    let saved = store.save(&doc.id, &doc.revision, &next).unwrap();
    assert!(saved.durable);
    assert!(matches!(
        store.save(&doc.id, &doc.revision, "stale"),
        Err(Error::StaleRevision)
    ));
    let reopened = store.reopen(&doc.id, &saved.revision).unwrap();
    assert_eq!(reopened.source, next);
    assert_eq!(reopened.logical_path, "notes/Note.MdX");
    store.close(&doc.id).unwrap();
    assert_eq!(fds(&f.0), 1);
    assert_eq!(entries(&f.0.join("notes")), ["Note.MdX"]);
}

// Catches existing-leaf reads, replacement or temporary-file leaks on collisions.
#[test]
fn collisions_never_open_existing_payloads_or_replace_any_destination_type() {
    let f = Fixture::new();
    let outside = Fixture::new();
    let existing = f.file("existing.mdx", [0xff, 0xfe]);
    fs::set_permissions(&existing, fs::Permissions::from_mode(0o640)).unwrap();
    let secret = outside.file("secret.mdx", "outside");
    symlink(&secret, f.0.join("link.mdx")).unwrap();
    fs::create_dir(f.0.join("directory.mdx")).unwrap();
    let pipe = std::ffi::CString::new(f.0.join("pipe.mdx").as_os_str().as_encoded_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
    let mut existing_watch = Watch::new(&existing, libc::IN_OPEN | libc::IN_ACCESS);
    let mut outside_watch = Watch::new(&secret, libc::IN_OPEN | libc::IN_ACCESS);
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut store = Store::default();
    for name in ["existing.mdx", "link.mdx", "directory.mdx", "pipe.mdx"] {
        assert!(store
            .create_vault(&vault, name, "must not overwrite")
            .is_err());
        assert_eq!(fds(&f.0), 1);
        assert_eq!(fds(&outside.0), 0);
    }
    existing_watch.empty();
    outside_watch.empty();
    assert_eq!(
        fs::metadata(&existing).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert!(fs::symlink_metadata(f.0.join("link.mdx"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert!(fs::metadata(f.0.join("directory.mdx")).unwrap().is_dir());
    assert_eq!(fs::read(existing).unwrap(), [0xff, 0xfe]);
    existing_watch.observed();
    assert_eq!(fs::read(secret).unwrap(), b"outside");
    outside_watch.observed();
    assert_eq!(
        entries(&f.0),
        ["directory.mdx", "existing.mdx", "link.mdx", "pipe.mdx"]
    );
}

// Catches any parent I/O/publication before input and loaded-budget rejection.
#[test]
fn invalid_paths_source_and_exhausted_capacity_cannot_write() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut store = Store::default();
    let mut watch = Watch::new(
        &f.0,
        libc::IN_CREATE | libc::IN_MOVED_TO | libc::IN_OPEN | libc::IN_ACCESS,
    );
    for path in [
        "",
        "/note.mdx",
        "../note.mdx",
        "a/../note.mdx",
        "a//note.mdx",
        "./note.mdx",
        "a/./note.mdx",
        "a\\note.mdx",
        "a\0.mdx",
        ".git/note.mdx",
        "node_modules/a.js",
        ".programmable-notes/a.md",
        "x/.git/a.mdx",
        "note.mdx/",
        "note.txt",
    ] {
        assert!(
            store.create_vault(&vault, path, "safe").is_err(),
            "{path:?}"
        );
        watch.empty();
    }
    for path in [
        format!("{}note.mdx", "a/".repeat(17)),
        format!("{}.mdx", "a".repeat(4096)),
    ] {
        assert!(store.create_vault(&vault, &path, "safe").is_err());
        watch.empty();
    }
    assert!(store
        .create_vault(
            &vault,
            "oversized.mdx",
            &"é".repeat(MAX_SOURCE_BYTES / 2 + 1)
        )
        .is_err());
    watch.empty();
    for n in 0..32 {
        store
            .create_vault(&vault, &format!("{n}.mdx"), "created")
            .unwrap();
    }
    // Drain actual successful creation events before testing exhausted capacity.
    while watch.0.read(&mut [0; 4096]).is_ok() {}
    assert!(store.create_vault(&vault, "overflow.mdx", "safe").is_err());
    watch.empty();
    assert!(!f.0.join("overflow.mdx").exists());
}

// Catches re-resolving stale display paths and following symlink parents.
#[test]
fn root_and_ancestor_replacement_keep_creation_inside_retained_scope() {
    let f = Fixture::new();
    let outside = Fixture::new();
    fs::create_dir_all(f.0.join("ancestor/selected/notes")).unwrap();
    fs::create_dir(outside.0.join("notes")).unwrap();
    let selected = f.0.join("ancestor/selected");
    let vault = Vault::select_authorized(&selected).unwrap();
    fs::rename(&selected, f.0.join("ancestor/retained")).unwrap();
    symlink(&outside.0, &selected).unwrap();
    fs::rename(f.0.join("ancestor"), f.0.join("moved")).unwrap();
    symlink(&outside.0, f.0.join("ancestor")).unwrap();
    let mut store = Store::default();
    let doc = store
        .create_vault(&vault, "notes/note.md", "authorized")
        .unwrap();
    assert_eq!(
        doc.display_path,
        selected.join("notes/note.md").to_str().unwrap()
    );
    assert_eq!(
        fs::read(f.0.join("moved/retained/notes/note.md")).unwrap(),
        b"authorized"
    );
    assert!(!outside.0.join("notes/note.md").exists());
    symlink(&outside.0, f.0.join("moved/retained/link")).unwrap();
    assert!(store
        .create_vault(&vault, "link/escape.mdx", "bad")
        .is_err());
    assert!(store
        .create_vault(&vault, "missing/note.mdx", "bad")
        .is_err());
    assert!(!f.0.join("moved/retained/missing").exists());
    drop(vault);
    store
        .save(&doc.id, &doc.revision, "still authorized")
        .unwrap();
    assert_eq!(
        fs::read(f.0.join("moved/retained/notes/note.md")).unwrap(),
        b"still authorized"
    );
}

// Catches granting failed creations or leaving ordinary failed-write artifacts.
#[test]
fn readonly_parent_failure_retains_existing_grants_and_leaves_no_temporary() {
    assert_ne!(
        unsafe { libc::geteuid() },
        0,
        "Unprivileged permission evidence required"
    );
    let f = Fixture::new();
    fs::create_dir(f.0.join("locked")).unwrap();
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut store = Store::default();
    let original = store
        .create_vault(&vault, "original.mdx", "original")
        .unwrap();
    fs::set_permissions(f.0.join("locked"), fs::Permissions::from_mode(0o500)).unwrap();
    for _ in 0..16 {
        assert!(store
            .create_vault(&vault, "locked/note.mdx", "retained source")
            .is_err());
    }
    assert!(entries(&f.0.join("locked")).is_empty());
    assert_eq!(fds(&f.0), 2);
    fs::set_permissions(f.0.join("locked"), fs::Permissions::from_mode(0o700)).unwrap();
    store
        .save(&original.id, &original.revision, "existing still usable")
        .unwrap();
    for n in 0..31 {
        store
            .create_vault(&vault, &format!("locked/{n}.mdx"), "ok")
            .unwrap();
    }
    assert!(store.create_vault(&vault, "extra.mdx", "capacity").is_err());
}

// A real failing rename must not be advertised as a confirmed pre-publication refusal.
#[test]
fn failed_rename_is_uncertain_without_leaking_temporary_files_or_grants() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut store = Store::default();
    let original = store
        .create_vault(&vault, "original.mdx", "original")
        .unwrap();
    let mut temporary_events = Watch::new(&f.0, libc::IN_CREATE | libc::IN_DELETE);
    // Valid under the shared relative-path bound, but too long for a Linux basename.
    // Parent resolution succeeds; the kernel refuses the eventual renameat2.
    let path = format!("{}.mdx", "x".repeat(300));
    let error = store
        .create_vault(&vault, &path, "retained source")
        .unwrap_err();
    assert!(
        error
            .to_string()
            .contains("publication outcome is uncertain"),
        "{error}"
    );
    match error {
        Error::PublicationUncertain(error) => {
            assert_eq!(error.raw_os_error(), Some(libc::ENAMETOOLONG));
        }
        error => panic!("Expected uncertain publication after failed rename: {error:?}"),
    }
    temporary_events.observed();
    assert_eq!(entries(&f.0), ["original.mdx"]);
    assert_eq!(fds(&f.0), 2);
    store
        .save(&original.id, &original.revision, "still usable\r\n")
        .unwrap();
    for index in 0..31 {
        store
            .create_vault(&vault, &format!("{index}.mdx"), "ok")
            .unwrap();
    }
    assert!(store
        .create_vault(&vault, "overflow.mdx", "no room")
        .is_err());
}

#[test]
fn pre_rename_io_and_creation_collisions_keep_their_existing_classification() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut store = Store::default();
    match store.create_vault(&vault, "missing/note.mdx", "not published") {
        Err(Error::Io(error)) => assert_eq!(error.kind(), ErrorKind::NotFound),
        result => panic!("Expected pre-publication I/O failure: {result:?}"),
    }
    let created = store
        .create_vault(&vault, "note.mdx", "original\r\n")
        .unwrap();
    assert!(matches!(
        store.create_vault(&vault, "note.mdx", "must not overwrite"),
        Err(Error::Conflict)
    ));
    assert_eq!(fs::read(f.0.join("note.mdx")).unwrap(), b"original\r\n");
    store
        .save(&created.id, &created.revision, "still authorized")
        .unwrap();
    assert_eq!(entries(&f.0), ["note.mdx"]);
}

// Catches aggregate byte exhaustion publishing a file or consuming a grant.
#[test]
fn aggregate_budget_failure_does_not_publish_and_can_retry_after_releasing_bytes() {
    let f = Fixture::new();
    let vault = Vault::select_authorized(&f.0).unwrap();
    let mut store = Store::default();
    let source = "x".repeat(MAX_SOURCE_BYTES);
    let mut docs = Vec::new();
    for n in 0..16 {
        docs.push(
            store
                .create_vault(&vault, &format!("{n}.mdx"), &source)
                .unwrap(),
        );
    }
    assert!(store.create_vault(&vault, "last.mdx", &source).is_err());
    assert!(!f.0.join("last.mdx").exists());
    assert_eq!(entries(&f.0).len(), 16);
    store
        .save(&docs[0].id, &docs[0].revision, "smaller")
        .unwrap();
    assert_eq!(
        store
            .create_vault(&vault, "last.mdx", &source)
            .unwrap()
            .source,
        source
    );
}

// Catches dropping no-replace protection when independent creators compete.
#[test]
fn competing_creators_have_one_exact_winner_and_no_temporary_leftovers() {
    let f = Fixture::new();
    let barrier = Arc::new(Barrier::new(2));
    let workers = ["first\r\n😀", "second\nÉ"].map(|source| {
        let root = f.0.clone();
        let barrier = barrier.clone();
        thread::spawn(move || {
            let vault = Vault::select_authorized(&root).unwrap();
            let mut store = Store::default();
            barrier.wait();
            let result = store.create_vault(&vault, "note.mdx", source);
            (source, result)
        })
    });
    let results = workers.map(|worker| worker.join().unwrap());
    assert_eq!(
        results.iter().filter(|(_, result)| result.is_ok()).count(),
        1
    );
    let winner = results.iter().find(|(_, result)| result.is_ok()).unwrap();
    assert_eq!(fs::read(f.0.join("note.mdx")).unwrap(), winner.0.as_bytes());
    assert!(results
        .iter()
        .filter_map(|(_, result)| result.as_ref().err())
        .all(|error| matches!(error, Error::Conflict)));
    assert_eq!(entries(&f.0), ["note.mdx"]);
    assert_eq!(fds(&f.0), 0);
}

#[test]
fn conflict_copy_is_private_exclusive_and_inspection_never_replays_a_lost_reply() {
    use native_documents::{
        CopyAction::*,
        CopyContents::{Absent, Different, Match, NotDispatched},
        CopyOutcome::*,
        CopyRefusal,
    };
    let f = Fixture::new();
    let original = f.file("original.md", "external");
    let vault = Vault::select_authorized(&f.0).unwrap();
    let local = "\u{feff}# mine\r\n<Exact />\n";
    assert_eq!(
        vault.conflict_copy(1, "original.md", local, Publish),
        Refused {
            code: CopyRefusal::Conflict
        }
    );
    let path = "copy.md";
    let copy = |id, action| vault.conflict_copy(id, path, local, action);
    assert_eq!(
        copy(2, Publish),
        Created {
            durability_warning: false
        }
    );
    let target = f.0.join(path);
    assert_eq!(fs::read(&target).unwrap(), local.as_bytes());
    assert_eq!(
        fs::metadata(&target).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(copy(2, Inspect), Inspected { contents: Match });
    fs::write(&target, "another writer").unwrap();
    assert_eq!(
        copy(2, Inspect),
        Inspected {
            contents: Different
        }
    );
    assert_eq!(fs::read(&target).unwrap(), b"another writer");
    fs::rename(&target, f.0.join("moved.md")).unwrap();
    assert_eq!(copy(2, Inspect), Inspected { contents: Absent });
    assert_eq!(copy(2, Publish), Uncertain);
    assert!(!target.exists());
    assert_eq!(
        copy(3, Inspect),
        Inspected {
            contents: NotDispatched
        }
    );
    assert_eq!(copy(3, Publish), Uncertain);
    assert!(!target.exists());
    assert_eq!(
        copy(4, Publish),
        Created {
            durability_warning: false
        }
    );
    assert_eq!(fs::read(original).unwrap(), b"external");
}

#[test]
fn conflict_copy_refuses_foreign_scope_paths_ids_and_unsafe_entries() {
    use native_documents::{
        CopyAction::*, CopyContents::NotDispatched, CopyOutcome::*, CopyRefusal,
    };
    let f = Fixture::new();
    let outside = Fixture::new();
    let foreign = outside.file("foreign.md", "secret");
    symlink(&foreign, f.0.join("link.md")).unwrap();
    symlink(&outside.0, f.0.join("outside")).unwrap();
    let vault = Vault::select_authorized(&f.0).unwrap();
    let copy = |id, path: &str, source: &str, action| vault.conflict_copy(id, path, source, action);
    for path in [
        "../foreign.md",
        ".programmable-notes/file.md",
        "/ungranted.md",
        "bad.txt",
    ] {
        assert_eq!(
            copy(1, path, "local", Publish),
            Refused {
                code: CopyRefusal::Rejected
            }
        );
    }
    for id in [0, 1u64 << 53] {
        assert_eq!(
            copy(id, "copy.md", "local", Publish),
            Refused {
                code: CopyRefusal::Rejected
            }
        );
    }
    assert_eq!(
        copy(1, "big.md", &"x".repeat(MAX_SOURCE_BYTES + 1), Publish),
        Refused {
            code: CopyRefusal::Rejected
        }
    );
    assert!(!f.0.join("big.md").exists());
    assert!(matches!(
        copy(2, "outside/foreign.md", "local", Publish),
        Refused { .. }
    ));
    assert!(matches!(
        copy(3, "link.md", "local", Publish),
        Refused { .. }
    ));
    assert_eq!(
        copy(3, "link.md", "local", Inspect),
        Inspected {
            contents: native_documents::CopyContents::Refused
        }
    );
    assert_eq!(
        copy(4, "copy.md", "local", Publish),
        Created {
            durability_warning: false
        }
    );
    assert_eq!(copy(4, "link.md", "local", Inspect), Uncertain);
    assert_eq!(copy(4, "copy.md", "other", Inspect), Uncertain);
    assert_eq!(copy(3, "link.md", "local", Inspect), Uncertain);
    let other_vault = Vault::select_authorized(&outside.0).unwrap();
    assert_eq!(
        other_vault.conflict_copy(4, "copy.md", "local", Inspect),
        Inspected {
            contents: NotDispatched
        }
    );
    assert_eq!(fs::read(foreign).unwrap(), b"secret");
}

#[test]
fn conflict_copy_lost_collision_reply_can_clear_without_reading_or_replacing_the_occupant() {
    use native_documents::{CopyAction, CopyContents, CopyOutcome};
    let f = Fixture::new();
    let elsewhere = Fixture::new();
    let secret = elsewhere.file("private.md", "unrelated bytes");
    fs::create_dir(f.0.join("directory.md")).unwrap();
    symlink(&secret, f.0.join("symlink.md")).unwrap();
    let vault = Vault::select_authorized(&f.0).unwrap();
    for (id, name) in [(1, "directory.md"), (2, "symlink.md")] {
        assert!(matches!(
            vault.conflict_copy(id, name, "mine", CopyAction::Publish),
            CopyOutcome::Refused { .. }
        ));
        assert_eq!(
            vault.conflict_copy(id, name, "mine", CopyAction::Inspect),
            CopyOutcome::Inspected {
                contents: CopyContents::Refused
            }
        );
    }
    assert_eq!(fs::read(secret).unwrap(), b"unrelated bytes");
    assert!(f.0.join("directory.md").is_dir());
    assert!(f.0.join("symlink.md").is_symlink());
    assert_eq!(
        vault.conflict_copy(3, "fresh.md", "mine", CopyAction::Publish),
        CopyOutcome::Created {
            durability_warning: false
        }
    );
}

#[test]
fn export_note_copies_exact_bytes_without_replacing_any_entry() {
    let fixture = Fixture::new();
    let original = fixture.file("source/Proof.mdx", "original\n");
    let source = "\u{feff}# Chloé\r\n\r\n$x^2$\r\n";
    let destination = fixture.0.join("destination");
    fs::create_dir(&destination).unwrap();
    let folder = Vault::select_authorized(&destination).unwrap();
    let copy = destination.join("Proof.mdx");

    assert!(folder.export_note("Proof.mdx", source).unwrap());
    assert_eq!(fs::read(&copy).unwrap(), source.as_bytes());
    assert_eq!(fs::read(&original).unwrap(), b"original\n");
    assert!(matches!(
        folder.export_note("Proof.mdx", "replacement"),
        Err(Error::Conflict)
    ));
    assert_eq!(fs::read(&copy).unwrap(), source.as_bytes());

    symlink(fixture.0.join("missing.md"), destination.join("alias.md")).unwrap();
    assert!(matches!(
        folder.export_note("alias.md", source),
        Err(Error::Conflict)
    ));
    assert!(!fixture.0.join("missing.md").exists());
    for name in [
        "../escape.md",
        "sub/file.md",
        "code.tsx",
        "bad.txt",
        "a\u{0000}.md",
    ] {
        assert!(folder.export_note(name, source).is_err());
    }
    let hidden = destination.join(".programmable-notes");
    fs::create_dir(&hidden).unwrap();
    let reserved = Vault::select_authorized(&hidden).unwrap();
    assert!(reserved.export_note("copy.md", source).is_err());
    assert!(!hidden.join("copy.md").exists());
    assert!(!fixture.0.join("escape.md").exists());
    assert_eq!(fs::read(&copy).unwrap(), source.as_bytes());
}
