//! Independent effective-policy check for the optional fixed local child.
use std::path::{Component, Path};
fn group_path(value: &str) -> Result<&str, String> {
    let mut lines = value.lines();
    let path = lines
        .next()
        .and_then(|line| line.strip_prefix("0::/"))
        .ok_or("Unified cgroup required")?;
    if lines.next().is_some()
        || path.is_empty()
        || Path::new(path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        || !path.rsplit('/').next().is_some_and(|name| {
            name.starts_with("programmable-notes-preview-") && name.ends_with(".service")
        })
    {
        return Err("Fixed child requires its supervised service cgroup".into());
    }
    Ok(path)
}
fn editor_pid(group: &str) -> Result<u32, String> {
    let name = group
        .rsplit('/')
        .next()
        .and_then(|name| name.strip_prefix("programmable-notes-preview-"))
        .and_then(|name| name.strip_suffix(".service"))
        .ok_or("Editor unit identity missing")?;
    let (pid, suffix) = name.split_once('-').ok_or("Editor unit identity invalid")?;
    if suffix.is_empty() || !suffix.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("Editor unit identity invalid".into());
    }
    pid.parse::<u32>()
        .ok()
        .filter(|pid| *pid > 1)
        .ok_or("Editor PID invalid".into())
}
pub fn verify() -> Result<(), String> {
    let read = |path: &Path| {
        std::fs::read_to_string(path).map_err(|_| "Effective fixed policy unavailable".to_string())
    };
    let group = read(Path::new("/proc/self/cgroup"))?;
    let root = Path::new("/sys/fs/cgroup").join(group_path(&group)?);
    preview_policy::verify_values(
        &read(&root.join("memory.max"))?,
        &read(&root.join("memory.swap.max"))?,
        &read(&root.join("cpu.max"))?,
        &read(&root.join("pids.max"))?,
    )?;
    let status = read(Path::new("/proc/self/status"))?;
    // The editor verifies the actual separate network namespace before releasing
    // stdin. The restricted child cannot inspect the editor's /proc namespace
    // (EPERM/EACCES across the user namespace), so it does not duplicate that claim.
    // Unit naming is a locator, not authentication against hostile same-UID units.
    editor_pid(group_path(&group)?)?;
    if !status
        .lines()
        .any(|line| line.split_whitespace().collect::<Vec<_>>() == ["NoNewPrivs:", "1"])
    {
        return Err("Fixed child requires NoNewPrivileges".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn derives_only_bounded_editor_pid_from_supervisor_unit_name() {
        assert_eq!(
            editor_pid("app.slice/programmable-notes-preview-1234-987654321.service").unwrap(),
            1234
        );
        for value in [
            "programmable-notes-preview-0-123.service",
            "programmable-notes-preview-1-123.service",
            "programmable-notes-preview-4294967296-123.service",
            "programmable-notes-preview-1234-x.service",
            "programmable-notes-preview-1234-.service",
            "arbitrary.service",
        ] {
            assert!(editor_pid(value).is_err(), "{value}");
        }
    }
    #[test]
    fn accepts_only_normal_supervised_unified_paths() {
        assert_eq!(group_path("0::/user.slice/user-1000.slice/user@1000.service/app.slice/programmable-notes-preview-123-456.service\n").unwrap(), "user.slice/user-1000.slice/user@1000.service/app.slice/programmable-notes-preview-123-456.service");
        for path in [
            "0::/",
            "0::/../programmable-notes-preview-1.service",
            "0::/ordinary.service",
            "0::/programmable-notes-preview-1.service\n1:memory:/fake",
            "0:://programmable-notes-preview-1.service",
        ] {
            assert!(group_path(path).is_err(), "{path:?}")
        }
    }
}
