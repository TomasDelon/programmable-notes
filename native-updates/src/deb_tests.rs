use super::inspect_deb;
use std::{fs, os::unix::fs::PermissionsExt, process::Command};

/// Build only a control archive in a private directory. No scripts or install step.
pub(super) fn package(name: &str, architecture: &str, version: &str) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    let tree = root.path().join("tree");
    let metadata = tree.join("DEBIAN");
    fs::create_dir_all(&metadata).unwrap();
    // dpkg-deb validates the control directory mode even under a private umask.
    fs::set_permissions(&metadata, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(
        metadata.join("control"),
        format!(
            "Package: {name}\nVersion: {version}\nArchitecture: {architecture}\n\
             Maintainer: Test Fixture <fixture@example.invalid>\nDescription: Empty test package\n"
        ),
    )
    .unwrap();
    let output = Command::new("/usr/bin/dpkg-deb")
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .args(["--build", "--root-owner-group", "-Znone"])
        .arg(tree)
        .arg(root.path().join("candidate.deb"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    root
}

#[test]
fn actual_deb_requires_expected_identity_before_querying_the_installed_version() {
    for (name, architecture, version) in [
        ("other-app", "amd64", "1.2.3"),
        ("programmable-notes", "arm64", "1.2.3"),
        ("programmable-notes", "amd64", "1.2.4"),
    ] {
        let fixture = package(name, architecture, version);
        let error = inspect_deb(&fixture.path().join("candidate.deb"), "1.2.3", || {
            panic!("a package with mismatched identity must be rejected before querying dpkg")
        })
        .unwrap_err();
        assert!(error.contains("expected Linux version"));
    }
}

#[test]
fn actual_deb_rejects_a_downgrade_against_the_observed_package_manager_version() {
    let fixture = package("programmable-notes", "amd64", "1.2.3");
    let path = fixture.path().join("candidate.deb");
    assert_eq!(
        inspect_deb(&path, "1.2.3", || Ok("1.2.2".into())).unwrap(),
        "1.2.2"
    );
    for installed in ["1.2.3", "1.2.3-1", "1.3.0", "1:1.2.2"] {
        let error = inspect_deb(&path, "1.2.3", || Ok(installed.into())).unwrap_err();
        assert!(error.contains("already this version or newer"));
    }
}
