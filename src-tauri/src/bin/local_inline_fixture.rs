//! Local fixed child only. The guest UID1001 host remains a separate entry.
#[path = "../inline_fixture_admission.rs"]
mod admission;
#[path = "../../../scripts/native-inline-react-v1/host/src/fixed_child.rs"]
mod fixed_child;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    std::hint::black_box(fixed_child::BUILD_EVIDENCE);
    let uid = unsafe { libc::getuid() };
    if uid == 0
        || unsafe { libc::geteuid() } != uid
        || std::env::args_os().skip(1).collect::<Vec<_>>() != ["--preview-child"]
    {
        return Err("Fixed child requires a same-user supervised invocation".into());
    }
    admission::verify()?;
    // Never open the owner's browser profile. These directories are newly created,
    // private and retained for evidence; no existing data is changed or removed.
    let profile = std::env::temp_dir().join(format!("pn-fixed-child-{}", std::process::id()));
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().mode(0o700).create(&profile)?;
    for (variable, name) in [
        ("XDG_CONFIG_HOME", "config"),
        ("XDG_DATA_HOME", "data"),
        ("XDG_CACHE_HOME", "cache"),
    ] {
        let path = profile.join(name);
        std::fs::DirBuilder::new().mode(0o700).create(&path)?;
        std::env::set_var(variable, path);
    }
    std::env::set_var("GDK_BACKEND", "x11");
    std::env::set_var("GSETTINGS_BACKEND", "memory");
    std::env::remove_var("WAYLAND_DISPLAY");
    fixed_child::child()
}
