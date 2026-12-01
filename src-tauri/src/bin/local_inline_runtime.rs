//! Optional authored-runtime candidate. No Tauri or host IPC in this process.
#[path = "../inline_fixture_admission.rs"]
mod admission;
#[path = "../inline_child.rs"]
mod inline_child;
#[cfg(test)]
#[path = "../inline_geometry.rs"]
mod inline_geometry;
#[path = "../inline_protocol.rs"]
mod inline_protocol;
#[path = "../preview_activation.rs"]
mod preview_activation;
#[path = "../preview_browser_guards.rs"]
mod preview_browser_guards;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let uid = unsafe { libc::getuid() };
    if uid == 0
        || unsafe { libc::geteuid() } != uid
        || std::env::args_os().skip(1).collect::<Vec<_>>() != ["--preview-child"]
    {
        return Err("Inline child requires a same-user supervised invocation".into());
    }
    admission::verify()?;
    use std::os::unix::fs::DirBuilderExt;
    let profile = std::env::temp_dir().join(format!("pn-inline-child-{}", std::process::id()));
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
    inline_child::run()
}
