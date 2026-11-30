#![cfg(target_os = "linux")]
use native_documents::{new_vault_session_token, Store, Vault, MAX_DOCUMENTS, MAX_SOURCE_BYTES};
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::PathBuf,
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "pn-vault-content-{}",
            new_vault_session_token().unwrap()
        ));
        fs::create_dir_all(root.join("vault/nested")).unwrap();
        Self(root)
    }
    fn vault(&self) -> Vault {
        Vault::select_authorized(&self.0.join("vault")).unwrap()
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join("vault").join(name)
    }
    fn fds(&self) -> usize {
        fs::read_dir("/proc/self/fd")
            .unwrap()
            .flatten()
            .filter_map(|entry| fs::read_link(entry.path()).ok())
            .filter(|path| path.starts_with(&self.0))
            .count()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn paths(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| name.to_string()).collect()
}
fn read(vault: &Vault, names: &[&str]) -> Value {
    serde_json::to_value(vault.read_sources(&paths(names)).unwrap()).unwrap()
}

#[test]
fn vault_content_bounds_order_and_exact_source() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    let source = "\u{feff}# α\r\n<Exact value={1} />\r\n";
    fs::write(fixture.path("nested/first.mdx"), source).unwrap();
    fs::set_permissions(
        fixture.path("nested/first.mdx"),
        fs::Permissions::from_mode(0o444),
    )
    .unwrap();
    fs::write(fixture.path("blank.md"), b"").unwrap();
    fs::write(fixture.path("invalid.md"), [255]).unwrap();
    fs::write(fixture.path("giant.md"), vec![b'a'; MAX_SOURCE_BYTES + 1]).unwrap();
    let module = "export const title = 'é';\r\n";
    fs::write(fixture.path("module.js"), module).unwrap();
    let names = [
        "missing.md",
        "nested/first.mdx",
        "invalid.md",
        "giant.md",
        "blank.md",
        "module.js",
    ];
    let result = read(&vault, &names);
    assert_eq!(result["consumed"], names.len());
    assert_eq!(result["entries"][5]["status"], "read");
    assert_eq!(result["entries"][5]["source"], module);
    for (i, name) in names.iter().enumerate() {
        assert_eq!(result["entries"][i]["path"], *name);
    }
    for i in [0, 2, 3] {
        assert_eq!(
            result["entries"][i],
            json!({"path":names[i],"status":"unavailable"})
        );
    }
    let first = &result["entries"][1];
    assert_eq!(first["source"], source);
    assert_eq!(first["status"], "read");
    let rev = first["revision"].as_str().unwrap();
    assert!(
        rev.len() == 64
            && rev
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    );
    assert_eq!(result["entries"][4]["source"], "");
    let empty_revision = result["entries"][4]["revision"].clone();
    assert_eq!(
        empty_revision,
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(read(&vault, &names), result);
    assert_eq!(
        fs::read(fixture.path("nested/first.mdx")).unwrap(),
        source.as_bytes()
    );
    assert_eq!(
        fs::metadata(fixture.path("nested/first.mdx"))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777,
        0o444
    );
    for list in [
        vec![],
        paths(&["blank.md", "blank.md"]),
        paths(&["blank.md", "../outside.md"]),
        paths(&[".git/info.md"]),
        paths(&["unsupported.txt"]),
        paths(&["/tmp/file.md"]),
        (0..9).map(|i| format!("{i}.md")).collect(),
    ] {
        assert!(vault.read_sources(&list).is_err());
    }
    for name in ["a.md", "b.md", "c.md"] {
        fs::write(fixture.path(name), "é".repeat(MAX_SOURCE_BYTES / 2)).unwrap();
    }
    let result = read(&vault, &["a.md", "missing.md", "b.md", "c.md"]);
    assert_eq!(result["consumed"], 3);
    assert_eq!(result["entries"].as_array().unwrap().len(), 3);
    assert_eq!(read(&vault, &["c.md"])["consumed"], 1);
    fs::write(fixture.path("blank.md"), "changed").unwrap();
    assert_ne!(
        read(&vault, &["blank.md"])["entries"][0]["revision"],
        empty_revision
    );
}

#[test]
fn vault_content_remains_scoped_and_releases_fds_without_consuming_grants() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    fs::create_dir(fixture.0.join("outside")).unwrap();
    fs::write(fixture.0.join("outside/canary.md"), "private canary").unwrap();
    symlink(fixture.0.join("outside"), fixture.path("redirect")).unwrap();
    symlink(
        fixture.0.join("outside/canary.md"),
        fixture.path("canary.md"),
    )
    .unwrap();
    for name in ["canary.md", "redirect/canary.md"] {
        assert_eq!(
            read(&vault, &[name])["entries"][0],
            json!({"path":name,"status":"unavailable"})
        );
    }
    let names: Vec<_> = (0..MAX_DOCUMENTS + 8).map(|i| format!("{i}.md")).collect();
    for (i, name) in names.iter().enumerate() {
        fs::write(fixture.path(name), format!("note {i}")).unwrap();
    }
    let before = fixture.fds();
    let mut store = Store::default();
    let docs = store.open_vault(&vault, &names[..MAX_DOCUMENTS]).unwrap();
    let opened = fixture.fds();
    for group in names.chunks(8) {
        let batch = vault.read_sources(group).unwrap();
        assert_eq!(batch.consumed, group.len());
        assert_eq!(
            serde_json::to_value(batch).unwrap()["entries"][group.len() - 1]["status"],
            "read"
        );
    }
    assert_eq!(fixture.fds(), opened);
    for doc in docs {
        store.close(&doc.id).unwrap();
    }
    assert_eq!(fixture.fds(), before);
    assert_eq!(
        fs::read_to_string(fixture.0.join("outside/canary.md")).unwrap(),
        "private canary"
    );
}
