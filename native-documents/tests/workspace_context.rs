#![cfg(target_os = "linux")]
use native_documents::context::{
    self, ContextChange, ContextState, DisplayPreferences, VaultHint, CONTEXT_FILE,
    MAX_CONTEXT_BYTES,
};
use std::{
    fs,
    os::unix::fs::{symlink, MetadataExt, PermissionsExt},
    path::PathBuf,
};
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "pn-context-{}",
            native_documents::new_vault_session_token().unwrap()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn root(&self) -> PathBuf {
        self.0.join("app-context")
    }
    fn state(&self, bytes: &[u8]) {
        fs::create_dir(self.root()).unwrap();
        fs::set_permissions(self.root(), fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(self.root().join(CONTEXT_FILE), bytes).unwrap();
        fs::set_permissions(
            self.root().join(CONTEXT_FILE),
            fs::Permissions::from_mode(0o600),
        )
        .unwrap();
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn status(value: impl serde::Serialize) -> serde_json::Value {
    serde_json::to_value(value).unwrap()
}

#[test]
fn missing_read_is_side_effect_free_and_initial_write_is_private_and_durable() {
    let f = Fixture::new();
    let read = status(context::read(&f.root()));
    assert_eq!(read["status"], "missing");
    assert_eq!(read["writable"], true);
    assert!(!f.root().exists());
    let result = status(context::write(
        &f.root(),
        ContextChange::Preferences(DisplayPreferences::default()),
    ));
    assert_eq!(result["status"], "saved");
    assert_eq!(result["warning"], serde_json::Value::Null);
    assert_eq!(fs::metadata(f.root()).unwrap().mode() & 0o7777, 0o700);
    assert_eq!(
        fs::metadata(f.root().join(CONTEXT_FILE)).unwrap().mode() & 0o7777,
        0o600
    );
    assert_eq!(status(context::read(&f.root()))["status"], "ready");
}
#[test]
fn preference_and_navigation_patches_preserve_each_other_without_persisting_authority() {
    let f = Fixture::new();
    let hint = VaultHint {
        display_path: "/synthetic/Notes".into(),
        relative_path: Some("nested/note.mdx".into()),
    };
    assert_eq!(
        status(context::write(&f.root(), ContextChange::Remember(hint)))["status"],
        "saved"
    );
    let display: DisplayPreferences = serde_json::from_value(serde_json::json!({"mode":"preview","theme":"light","showComponentSource":true,"corePlugins":{"math":false,"react":false}})).unwrap();
    assert_eq!(
        status(context::write(
            &f.root(),
            ContextChange::Preferences(display)
        ))["status"],
        "saved"
    );
    let bytes = fs::read(f.root().join(CONTEXT_FILE)).unwrap();
    let state: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(state["lastVaultHint"]["relativePath"], "nested/note.mdx");
    assert_eq!(state["display"]["theme"], "light");
    assert_eq!(state["display"]["corePlugins"]["react"], false);
    for forbidden in [
        "vaultId",
        "sessionId",
        "cursor",
        "source",
        "revision",
        "grant",
    ] {
        assert!(!state.as_object().unwrap().contains_key(forbidden));
    }
}
#[test]
fn corrupt_unsupported_and_extra_field_state_is_retained_and_never_repaired() {
    let valid = serde_json::to_vec(&ContextState::default()).unwrap();
    let mut future: serde_json::Value = serde_json::from_slice(&valid).unwrap();
    future["schema"] = 2.into();
    let mut extra: serde_json::Value = serde_json::from_slice(&valid).unwrap();
    extra["source"] = "Must not persist".into();
    for bytes in [
        b"not JSON".to_vec(),
        serde_json::to_vec(&future).unwrap(),
        serde_json::to_vec(&extra).unwrap(),
        vec![b' '; MAX_CONTEXT_BYTES + 1],
    ] {
        let f = Fixture::new();
        f.state(&bytes);
        assert_eq!(status(context::read(&f.root()))["status"], "unavailable");
        assert_eq!(
            status(context::write(
                &f.root(),
                ContextChange::Preferences(DisplayPreferences::default())
            ))["status"],
            "refused"
        );
        assert_eq!(fs::read(f.root().join(CONTEXT_FILE)).unwrap(), bytes);
    }
}
#[test]
fn symlink_ancestor_leaf_and_hardlinks_cannot_redirect_or_modify_outside_state() {
    for kind in ["ancestor", "leaf", "hardlink"] {
        let f = Fixture::new();
        let foreign = f.0.join("foreign");
        fs::create_dir(&foreign).unwrap();
        fs::set_permissions(&foreign, fs::Permissions::from_mode(0o700)).unwrap();
        let bytes = serde_json::to_vec(&ContextState::default()).unwrap();
        fs::write(foreign.join(CONTEXT_FILE), &bytes).unwrap();
        fs::set_permissions(
            foreign.join(CONTEXT_FILE),
            fs::Permissions::from_mode(0o600),
        )
        .unwrap();
        if kind == "ancestor" {
            symlink(&foreign, f.root()).unwrap();
        } else {
            fs::create_dir(f.root()).unwrap();
            fs::set_permissions(f.root(), fs::Permissions::from_mode(0o700)).unwrap();
            if kind == "leaf" {
                symlink(foreign.join(CONTEXT_FILE), f.root().join(CONTEXT_FILE)).unwrap();
            } else {
                fs::hard_link(foreign.join(CONTEXT_FILE), f.root().join(CONTEXT_FILE)).unwrap();
            }
        }
        assert_eq!(status(context::read(&f.root()))["status"], "unavailable");
        assert_eq!(
            status(context::write(
                &f.root(),
                ContextChange::Preferences(DisplayPreferences::default())
            ))["status"],
            "refused"
        );
        assert_eq!(fs::read(foreign.join(CONTEXT_FILE)).unwrap(), bytes);
    }
}
#[test]
fn insecure_existing_modes_are_not_chmodded_or_overwritten() {
    for mode in [0o644, 0o400] {
        let f = Fixture::new();
        let bytes = serde_json::to_vec(&ContextState::default()).unwrap();
        f.state(&bytes);
        fs::set_permissions(
            f.root().join(CONTEXT_FILE),
            fs::Permissions::from_mode(mode),
        )
        .unwrap();
        assert_eq!(
            status(context::write(
                &f.root(),
                ContextChange::Preferences(DisplayPreferences::default())
            ))["status"],
            "refused"
        );
        assert_eq!(
            fs::metadata(f.root().join(CONTEXT_FILE)).unwrap().mode() & 0o7777,
            mode
        );
        assert_eq!(fs::read(f.root().join(CONTEXT_FILE)).unwrap(), bytes);
    }
}
#[test]
fn closed_display_schema_and_unsafe_hints_are_refused_before_creating_storage() {
    for value in [
        serde_json::json!({"mode":"split","theme":"dark","showComponentSource":false,"corePlugins":{"math":true,"react":true}}),
        serde_json::json!({"mode":"source","theme":"dark","showComponentSource":false,"corePlugins":{"math":true,"react":true,"shell":true}}),
        serde_json::json!({"mode":"source","theme":"dark","showComponentSource":false,"corePlugins":{"math":true,"react":true},"token":"forbidden"}),
    ] {
        assert!(serde_json::from_value::<DisplayPreferences>(value).is_err());
    }
    for path in [
        "../outside.md",
        "/absolute.md",
        ".git/note.md",
        "bad\\path.md",
        "wrong.txt",
    ] {
        let f = Fixture::new();
        let hint = VaultHint {
            display_path: "/synthetic".into(),
            relative_path: Some(path.into()),
        };
        assert_eq!(
            status(context::write(&f.root(), ContextChange::Remember(hint)))["status"],
            "refused"
        );
        assert!(!f.root().exists());
    }
}

#[test]
fn nullable_keys_are_required_and_insecure_directory_is_not_repaired() {
    let mut value = serde_json::to_value(ContextState::default()).unwrap();
    value.as_object_mut().unwrap().remove("lastVaultHint");
    assert!(serde_json::from_value::<ContextState>(value).is_err());
    assert!(
        serde_json::from_value::<VaultHint>(serde_json::json!({"displayPath":"/synthetic"}))
            .is_err()
    );
    let f = Fixture::new();
    fs::create_dir(f.root()).unwrap();
    fs::set_permissions(f.root(), fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(status(context::read(&f.root()))["status"], "unavailable");
    assert_eq!(
        status(context::write(
            &f.root(),
            ContextChange::Preferences(DisplayPreferences::default())
        ))["status"],
        "refused"
    );
    assert_eq!(fs::metadata(f.root()).unwrap().mode() & 0o7777, 0o755);
    assert!(!f.root().join(CONTEXT_FILE).exists());
}

#[test]
fn restores_only_the_same_previously_authorized_vault() {
    let f = Fixture::new();
    let path = f.0.join("vault");
    fs::create_dir(&path).unwrap();
    let vault = native_documents::Vault::select_authorized(&path).unwrap();
    let hint = VaultHint {
        display_path: path.to_str().unwrap().into(),
        relative_path: Some("example.md".into()),
    };
    assert_eq!(
        context::write(&f.root(), ContextChange::Remember(hint.clone())).status,
        context::WriteStatus::Saved
    );
    assert!(context::restore_vault(&f.root()).is_none());

    let change = ContextChange::remember_authorized(hint, &vault).unwrap();
    assert_eq!(
        context::write(&f.root(), change).status,
        context::WriteStatus::Saved
    );
    assert!(status(context::read(&f.root()).public_read())["context"]
        .get("vaultAuthority")
        .is_none());

    assert_eq!(
        context::write(
            &f.root(),
            ContextChange::Preferences(DisplayPreferences::default()),
        )
        .status,
        context::WriteStatus::Saved
    );
    fs::write(path.join("example.md"), b"original").unwrap();
    assert!(context::restore_vault(&f.root()).is_some());

    let moved = f.0.join("moved");
    fs::rename(&path, &moved).unwrap();
    assert!(context::restore_vault(&f.root()).is_none());
    symlink(&moved, &path).unwrap();
    assert!(context::restore_vault(&f.root()).is_none());
    fs::rename(&path, f.0.join("held-symlink")).unwrap();
    fs::create_dir(&path).unwrap();
    fs::write(path.join("example.md"), b"replacement").unwrap();
    assert!(context::restore_vault(&f.root()).is_none());
}

#[test]
fn recent_shortcuts_keep_web_order_and_scope_across_reopened_vaults() {
    use native_documents::{context::RecentChange, Vault};
    let f = Fixture::new();
    let a_path = f.0.join("a");
    let b_path = f.0.join("b");
    fs::create_dir(&a_path).unwrap();
    fs::create_dir(&b_path).unwrap();
    let a = Vault::select_authorized(&a_path).unwrap();
    let b = Vault::select_authorized(&b_path).unwrap();
    assert!(context::recent_paths(&f.root(), &a).unwrap().is_empty());
    assert!(!f.root().exists());

    let add = |vault, path: &str| {
        context::change_recents(&f.root(), vault, RecentChange::Add(path.into())).unwrap()
    };
    assert_eq!(add(&a, "one.md"), ["one.md"]);
    assert_eq!(add(&a, "two.mdx"), ["one.md", "two.mdx"]);
    assert_eq!(add(&a, "one.md"), ["one.md", "two.mdx"]);
    assert_eq!(add(&b, "two.mdx"), ["two.mdx"]);
    assert_eq!(
        context::change_recents(&f.root(), &a, RecentChange::Remove("one.md".into())).unwrap(),
        ["two.mdx"]
    );

    let reopened = Vault::select_authorized(&a_path).unwrap();
    assert_eq!(
        context::recent_paths(&f.root(), &reopened).unwrap(),
        ["two.mdx"]
    );
    assert_eq!(add(&reopened, "one.md"), ["two.mdx", "one.md"]);
    assert!(context::change_recents(
        &f.root(),
        &reopened,
        RecentChange::Add("../elsewhere.md".into())
    )
    .is_err());
    let moved = context::change_recents(
        &f.root(),
        &reopened,
        RecentChange::Move {
            previous: "two.mdx".into(),
            destination: "renamed.mdx".into(),
        },
    )
    .unwrap();
    assert_eq!(moved, ["renamed.mdx", "one.md"]);
    let moved_unlisted = context::change_recents(
        &f.root(),
        &reopened,
        RecentChange::Move {
            previous: "not-listed.md".into(),
            destination: "other.md".into(),
        },
    )
    .unwrap();
    assert_eq!(moved_unlisted, moved);

    for i in 1..=31 {
        add(&reopened, &format!("note-{i}.md"));
    }
    let recent = context::recent_paths(&f.root(), &reopened).unwrap();
    assert_eq!(recent.len(), 30);
    assert_eq!(recent.first().unwrap(), "note-2.md");
    assert_eq!(recent.last().unwrap(), "note-31.md");

    fs::rename(&a_path, f.0.join("original")).unwrap();
    fs::create_dir(&a_path).unwrap();
    let replacement = Vault::select_authorized(&a_path).unwrap();
    assert!(context::recent_paths(&f.root(), &replacement)
        .unwrap()
        .is_empty());
    assert_eq!(context::recent_paths(&f.root(), &b).unwrap(), ["two.mdx"]);
}

#[test]
fn recent_changes_from_two_windows_merge_and_unsafe_state_is_retained() {
    use native_documents::{context::RecentChange, Vault};
    use std::sync::Barrier;
    let f = Fixture::new();
    let vault_path = f.0.join("vault");
    fs::create_dir(&vault_path).unwrap();
    let first = Vault::select_authorized(&vault_path).unwrap();
    let second = Vault::select_authorized(&vault_path).unwrap();
    let root = f.root();
    context::change_recents(&root, &first, RecentChange::Add("old.md".into())).unwrap();
    let both = Barrier::new(2);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            both.wait();
            context::change_recents(&root, &first, RecentChange::Add("new.md".into())).unwrap();
        });
        scope.spawn(|| {
            both.wait();
            context::change_recents(&root, &second, RecentChange::Remove("old.md".into())).unwrap();
        });
    });
    assert_eq!(context::recent_paths(&root, &first).unwrap(), ["new.md"]);

    let shelf = root.join("recents-v1.json");
    fs::write(&shelf, b"preserve malformed state").unwrap();
    assert!(context::recent_paths(&root, &first).is_err());
    assert!(context::change_recents(&root, &first, RecentChange::Add("newer.md".into())).is_err());
    assert_eq!(fs::read(&shelf).unwrap(), b"preserve malformed state");
}
