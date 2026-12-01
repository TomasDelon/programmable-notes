#![cfg(target_os = "linux")]
use native_documents::{ImportStatus, PreparedImport, Vault};
use std::ffi::CString;
use std::fs;
use std::os::unix::{
    ffi::OsStrExt,
    fs::{symlink, PermissionsExt},
};
use std::path::PathBuf;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "pn-import-{}",
            native_documents::new_vault_session_token().unwrap()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn folder(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir(&path).unwrap();
        path
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn copies_exact_related_sources_and_leaves_existing_occupants_and_originals_intact() {
    let f = Fixture::new();
    let target = f.folder("target");
    let inputs = f.folder("inputs");
    let note = inputs.join("lesson.mdx");
    let component = inputs.join("Widget.tsx");
    let occupied = inputs.join("occupied.md");
    let note_bytes = b"\xef\xbb\xbfimport Widget from './Widget.tsx'\r\n\r\n<Widget />\r\n";
    let widget_bytes = b"export default function Widget() { return <span>Example</span> }\r\n";
    fs::write(&note, note_bytes).unwrap();
    fs::write(&component, widget_bytes).unwrap();
    fs::write(&occupied, b"external original\r\n").unwrap();
    fs::set_permissions(&note, fs::Permissions::from_mode(0o640)).unwrap();
    fs::write(target.join("occupied.md"), b"keep existing").unwrap();

    let vault = Vault::select_authorized(&target).unwrap();
    let selected =
        PreparedImport::from_selection(&[note.clone(), occupied.clone(), component.clone()])
            .unwrap();
    let result = vault.publish_import(selected);
    assert_eq!(
        result
            .into_iter()
            .map(|item| (item.relative_path, item.status))
            .collect::<Vec<_>>(),
        [
            ("lesson.mdx".into(), ImportStatus::Imported),
            ("occupied.md".into(), ImportStatus::Occupied),
            ("Widget.tsx".into(), ImportStatus::Imported),
        ]
    );
    assert_eq!(fs::read(target.join("lesson.mdx")).unwrap(), note_bytes);
    assert_eq!(fs::read(target.join("Widget.tsx")).unwrap(), widget_bytes);
    assert_eq!(
        fs::read(target.join("occupied.md")).unwrap(),
        b"keep existing"
    );
    assert_eq!(fs::read(note).unwrap(), note_bytes);
    assert_eq!(fs::read(component).unwrap(), widget_bytes);
    assert_eq!(fs::read(occupied).unwrap(), b"external original\r\n");
    assert_eq!(
        fs::metadata(inputs.join("lesson.mdx"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o640
    );
}

#[test]
fn refuses_ambiguous_or_malformed_selections_before_publishing_any_copy() {
    let f = Fixture::new();
    let target = f.folder("target");
    let first = f.folder("one");
    let second = f.folder("two");
    let original = first.join("lesson.md");
    let duplicate = second.join("lesson.md");
    let malformed = second.join("malformed.mdx");
    let linked = second.join("linked.mdx");
    let pipe = second.join("pipe.md");
    fs::write(&original, b"One").unwrap();
    fs::write(&duplicate, b"Two").unwrap();
    fs::write(&malformed, [0xff]).unwrap();
    symlink(&original, &linked).unwrap();
    let pipe_name = CString::new(pipe.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(pipe_name.as_ptr(), 0o600) }, 0);

    for invalid in [duplicate, malformed, linked, pipe] {
        assert!(PreparedImport::from_selection(&[original.clone(), invalid]).is_err());
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
    }
    assert_eq!(fs::read(original).unwrap(), b"One");
}

#[test]
fn rejects_an_import_above_either_byte_limit_before_publication() {
    let f = Fixture::new();
    let target = f.folder("target");
    let inputs = f.folder("inputs");
    let oversized = inputs.join("oversized.md");
    let largest = vec![b'x'; native_documents::MAX_SOURCE_BYTES];
    fs::write(&oversized, [largest.as_slice(), b"x"].concat()).unwrap();
    assert!(PreparedImport::from_selection(&[oversized]).is_err());

    let selected: Vec<PathBuf> = (0..17)
        .map(|index| {
            let item = inputs.join(format!("part-{index}.md"));
            fs::write(&item, &largest).unwrap();
            item
        })
        .collect();
    assert!(PreparedImport::from_selection(&selected).is_err());
    assert_eq!(fs::read_dir(target).unwrap().count(), 0);
}
