//! Linux resource boundary; never falls back to spawning an unrestricted preview.
#[cfg(target_os = "linux")]
mod control;
use std::{
    io::Write,
    path::Path,
    process::{Child, Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};
pub const MAX_HTML_BYTES: usize = 4 * 1024 * 1024;
/// Read one bounded control frame in the unprivileged child. Clean EOF retires
/// the stream; an incomplete header/body is never a new message boundary.
#[cfg(target_os = "linux")]
pub fn read_control_frame(reader: &mut impl std::io::Read) -> Result<Option<Vec<u8>>, String> {
    let mut header = [0u8; 4];
    loop {
        match reader.read(&mut header[..1]) {
            Ok(0) => return Ok(None),
            Ok(_) => break,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err("Preview control header unavailable".into()),
        }
    }
    reader
        .read_exact(&mut header[1..])
        .map_err(|_| "Incomplete preview control header")?;
    let length = u32::from_be_bytes(header) as usize;
    if length == 0 || length > MAX_HTML_BYTES {
        return Err("Invalid preview control frame size".into());
    }
    let mut bytes = vec![0; length];
    reader
        .read_exact(&mut bytes)
        .map_err(|_| "Incomplete preview control frame")?;
    Ok(Some(bytes))
}
pub const PROPERTIES: &[&str] = &[
    "MemoryMax=512M",
    "MemorySwapMax=0",
    "CPUQuota=25%",
    "TasksMax=128",
    "RuntimeMaxSec=60",
    "TimeoutStartSec=5",
    "TimeoutStopSec=1",
    "KillMode=control-group",
    "SendSIGKILL=yes",
    "OOMPolicy=kill",
    "NoNewPrivileges=yes",
    "PrivateNetwork=yes",
    "LimitCORE=0",
    "UMask=0077",
    "UnsetEnvironment=WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS WEBKIT_INSPECTOR_SERVER LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT GCONV_PATH GTK_MODULES GTK3_MODULES GTK_PATH GIO_EXTRA_MODULES GDK_PIXBUF_MODULE_FILE",
];
pub fn authorize(label: &str, child: bool) -> Result<(), String> {
    if label == "editor" && !child {
        Ok(())
    } else {
        Err("preview has no host capabilities".into())
    }
}
pub fn run_args(unit: &str, executable: &Path) -> Vec<String> {
    let mut args = vec![
        "--user",
        "--pipe",
        "--wait",
        "--collect",
        "--quiet",
        "--service-type=exec",
    ]
    .into_iter()
    .map(String::from)
    .collect::<Vec<_>>();
    args.push(format!("--unit={unit}"));
    args.push("--setenv=TAURI_WEBVIEW_AUTOMATION=false".into());
    args.extend(PROPERTIES.iter().map(|p| format!("--property={p}")));
    args.extend([
        "--".into(),
        "/usr/bin/env".into(),
        "-i".into(),
        "TAURI_WEBVIEW_AUTOMATION=false".into(),
        "TAURI_AUTOMATION=false".into(),
        executable.to_string_lossy().into_owned(),
        "--preview-child".into(),
    ]);
    args
}
pub fn verify_values(memory: &str, swap: &str, cpu: &str, tasks: &str) -> Result<(), String> {
    let memory = memory
        .trim()
        .parse::<u64>()
        .map_err(|_| "memory.max is not bounded")?;
    let tasks = tasks
        .trim()
        .parse::<u64>()
        .map_err(|_| "pids.max is not bounded")?;
    let parts = cpu.split_whitespace().collect::<Vec<_>>();
    if parts.len() != 2 {
        return Err("Invalid cpu.max".into());
    }
    let quota = parts[0]
        .parse::<u64>()
        .map_err(|_| "cpu.max is not bounded")?;
    let period = parts[1]
        .parse::<u64>()
        .map_err(|_| "Invalid cpu.max period")?;
    if memory == 0
        || memory > 536_870_912
        || tasks == 0
        || tasks > 128
        || swap.trim() != "0"
        || quota == 0
        || period == 0
        || quota > period / 4
    {
        return Err("Effective cgroup limits exceed preview policy".into());
    }
    Ok(())
}
pub fn verify_runtime_identity(
    editor_net: &str,
    preview_net: &str,
    editor_status: &str,
    preview_status: &str,
) -> Result<(), String> {
    if !editor_net.starts_with("net:[")
        || !preview_net.starts_with("net:[")
        || editor_net == preview_net
    {
        return Err("Preview network namespace is not isolated; systemd may have silently skipped PrivateNetwork".into());
    }
    let uid = |status: &str| {
        status
            .lines()
            .find(|l| l.starts_with("Uid:"))
            .and_then(|line| line.split_whitespace().nth(2))
            .map(str::to_owned)
    };
    let own = uid(editor_status).ok_or("Cannot verify editor user")?;
    if own == "0" || uid(preview_status).as_ref() != Some(&own) {
        return Err("Preview must run as the same non-root desktop user".into());
    }
    if !preview_status
        .lines()
        .any(|line| line.split_whitespace().collect::<Vec<_>>() == ["NoNewPrivs:", "1"])
    {
        return Err("Preview NoNewPrivileges is not active".into());
    }
    Ok(())
}
fn verify_process(unit: &str) -> Result<(), String> {
    let out = Command::new("systemctl")
        .args(["--user", "show", "--property=MainPID", "--value", unit])
        .output()
        .map_err(|e| e.to_string())?;
    let pid = String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<u32>()
        .map_err(|_| "Cannot verify preview PID")?;
    if pid == 0 {
        return Err("Preview process is not active".into());
    }
    let read = |p: String| {
        std::fs::read_to_string(p).map_err(|e| format!("Cannot verify process policy: {e}"))
    };
    let own_net = std::fs::read_link("/proc/self/ns/net").map_err(|e| e.to_string())?;
    let child_net = std::fs::read_link(format!("/proc/{pid}/ns/net")).map_err(|e| e.to_string())?;
    verify_runtime_identity(
        &own_net.to_string_lossy(),
        &child_net.to_string_lossy(),
        &read("/proc/self/status".into())?,
        &read(format!("/proc/{pid}/status"))?,
    )
}
fn verify_cgroup(unit: &str) -> Result<(), String> {
    let output = Command::new("systemctl")
        .args(["--user", "show", "--property=ControlGroup", "--value", unit])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("Cannot inspect preview cgroup".into());
    }
    let group = String::from_utf8_lossy(&output.stdout);
    let group = group.trim();
    if !group.starts_with('/') || group == "/" || group.split('/').any(|p| p == "..") {
        return Err("Invalid preview cgroup path".into());
    }
    let root = Path::new("/sys/fs/cgroup").join(group.trim_start_matches('/'));
    let read = |name| {
        std::fs::read_to_string(root.join(name)).map_err(|e| format!("Cannot verify {name}: {e}"))
    };
    verify_values(
        &read("memory.max")?,
        &read("memory.swap.max")?,
        &read("cpu.max")?,
        &read("pids.max")?,
    )
}
#[derive(Default)]
pub struct Supervisor {
    child: Option<Child>,
    unit: Option<String>,
    #[cfg(target_os = "linux")]
    control: Option<control::Writer>,
}
impl Supervisor {
    /// Only the owned wait connection, not renderer health or cgroup emptiness.
    /// Keep the unit and child handles so Stop still cleans up a disconnected job.
    pub fn connection_active(&mut self) -> Result<bool, String> {
        match self.child.as_mut() {
            Some(child) => child
                .try_wait()
                .map(|exit| exit.is_none())
                .map_err(|e| e.to_string()),
            None => Ok(false),
        }
    }
    pub fn stop(&mut self) -> Result<(), String> {
        #[cfg(target_os = "linux")]
        {
            self.control = None;
        }
        if let Some(unit) = self.unit.as_ref() {
            // systemd owns the complete WebKit process subtree, not only the launcher PID.
            let status = Command::new("systemctl")
                .args(["--user", "stop", unit])
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                let absent = Command::new("systemctl")
                    .args(["--user", "show", "--property=LoadState", "--value", unit])
                    .output()
                    .map_err(|e| e.to_string())?;
                if String::from_utf8_lossy(&absent.stdout).trim() != "not-found" {
                    return Err("Failed to stop preview unit; do not launch another".into());
                }
            }
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
        self.unit = None;
        Ok(())
    }
    pub fn start(&mut self, executable: &Path, html: &str) -> Result<String, String> {
        if html.len() > MAX_HTML_BYTES {
            return Err("Preview artifact exceeds 4 MiB".into());
        }
        let unit = self.launch(executable, Stdio::piped())?;
        let input = self.child.as_mut().and_then(|child| child.stdin.take());
        let Some(mut input) = input else {
            let _ = self.stop();
            return Err("Missing child input".into());
        };
        let write = input.write_all(html.as_bytes());
        drop(input);
        if write.is_err() {
            let _ = self.stop();
            return Err("Resource-isolated preview rejected input".into());
        }
        Ok(unit)
    }
    /// A single admitted service may own multiple views without multiplying budgets.
    /// Only the trusted host writes this stream; no child message grants authority.
    #[cfg(target_os = "linux")]
    pub fn start_stream(&mut self, executable: &Path, initial: &[u8]) -> Result<String, String> {
        control::validate(initial)?;
        let (reader, writer) =
            std::os::unix::net::UnixStream::pair().map_err(|error| error.to_string())?;
        let writer = control::Writer::new(writer)?;
        let input = Stdio::from(std::os::fd::OwnedFd::from(reader));
        let unit = self.launch(executable, input)?;
        self.control = Some(writer);
        if let Err(error) = self.send_control(initial) {
            let _ = self.stop();
            return Err(error);
        }
        Ok(unit)
    }
    /// Bytes reaching the kernel do not establish publication or a live renderer.
    #[cfg(target_os = "linux")]
    pub fn send_control(&mut self, bytes: &[u8]) -> Result<(), String> {
        if !self.connection_active()? {
            return Err("Preview connection has ended".into());
        }
        self.control
            .as_mut()
            .ok_or("Preview control stream is not active")?
            .send(bytes)
    }
    /// Wait for one native-applied sequence. Renderer messages are never receipts.
    #[cfg(target_os = "linux")]
    pub fn wait_control_applied(&mut self, sequence: u64) -> Result<(), String> {
        self.control
            .as_mut()
            .ok_or("Preview control stream is not active")?
            .wait_applied(sequence, std::time::Duration::from_secs(3))
    }
    fn launch(&mut self, executable: &Path, input: Stdio) -> Result<String, String> {
        if !cfg!(target_os = "linux") {
            return Err("Native preview requires the validated Linux resource backend; no unrestricted fallback".into());
        }
        self.stop()?;
        let manager = Command::new("systemctl")
            .args(["--user", "is-system-running"])
            .output()
            .map_err(|e| e.to_string())?;
        if !matches!(
            String::from_utf8_lossy(&manager.stdout).trim(),
            "running" | "degraded"
        ) {
            return Err(
                "A running user systemd manager and delegated cgroup v2 are required".into(),
            );
        }
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let unit = format!(
            "programmable-notes-preview-{}-{suffix}.service",
            std::process::id()
        );
        let mut args = run_args(&unit, executable);
        let index = args.len() - 2;
        let graphics = [
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "XDG_RUNTIME_DIR",
            "XAUTHORITY",
            "DBUS_SESSION_BUS_ADDRESS",
            "LANG",
            "LC_ALL",
        ]
        .iter()
        .filter_map(|name| {
            std::env::var(name)
                .ok()
                .map(|value| format!("{name}={value}"))
        });
        let render = [
            "WEBKIT_DISABLE_COMPOSITING_MODE",
            "WEBKIT_DISABLE_DMABUF_RENDERER",
        ]
        .into_iter()
        .filter(|name| std::env::var(*name).ok().as_deref() == Some("1"))
        .map(|name| format!("{name}=1"));
        args.splice(index..index, graphics.chain(render));
        let child = Command::new("systemd-run")
            .args(args)
            .stdin(input)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        self.unit = Some(unit.clone());
        self.child = Some(child);
        // The child blocks on stdin before creating WebKit. Verify real cgroup
        // controller files before sending any author artifact, not just unit properties.
        let ready = (|| {
            for _ in 0..50 {
                if Command::new("systemctl")
                    .args(["--user", "is-active", "--quiet", &unit])
                    .status()
                    .map_err(|e| e.to_string())?
                    .success()
                {
                    verify_cgroup(&unit)?;
                    return verify_process(&unit);
                }
                if self
                    .child
                    .as_mut()
                    .unwrap()
                    .try_wait()
                    .map_err(|e| e.to_string())?
                    .is_some()
                {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err("Preview resource unit did not become active".into())
        })();
        if let Err(error) = ready {
            if let Some(child) = self.child.as_mut() {
                drop(child.stdin.take());
            }
            let _ = self.stop();
            return Err(error);
        }
        Ok(unit)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "linux")]
    #[test]
    fn control_acknowledgements_are_exact_bounded_and_fail_closed() {
        use std::{
            io::Write,
            os::unix::net::UnixStream,
            time::{Duration, Instant},
        };
        let (writer, mut child) = UnixStream::pair().unwrap();
        let mut writer = control::Writer::new(writer).unwrap();
        child.write_all(&1u64.to_be_bytes()).unwrap();
        writer.wait_applied(1, Duration::from_millis(100)).unwrap();
        child.write_all(&3u64.to_be_bytes()).unwrap();
        assert!(writer.wait_applied(2, Duration::from_millis(100)).is_err());
        assert!(writer.send(b"must not append").is_err());
        let (writer, mut child) = UnixStream::pair().unwrap();
        let mut writer = control::Writer::new(writer).unwrap();
        child.write_all(&[0, 0, 0, 0]).unwrap();
        let start = Instant::now();
        assert!(writer.wait_applied(1, Duration::from_millis(30)).is_err());
        assert!(start.elapsed() < Duration::from_secs(1));
        assert!(writer.send(b"retired").is_err());
        let (writer, child) = UnixStream::pair().unwrap();
        let mut writer = control::Writer::new(writer).unwrap();
        drop(child);
        assert!(writer.wait_applied(1, Duration::from_millis(100)).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn control_reader_rejects_truncation_and_invalid_lengths_before_body_reads() {
        use std::io::Cursor;
        assert_eq!(
            read_control_frame(&mut Cursor::new(Vec::<u8>::new())).unwrap(),
            None
        );
        for bytes in [
            vec![0],
            vec![0, 0, 0],
            vec![0, 0, 0, 0],
            ((MAX_HTML_BYTES + 1) as u32).to_be_bytes().to_vec(),
            vec![0, 0, 0, 2, b'x'],
        ] {
            assert!(read_control_frame(&mut Cursor::new(bytes)).is_err());
        }
        let mut bytes = Vec::new();
        for value in [b"first".as_slice(), b"second".as_slice()] {
            bytes.extend_from_slice(&(value.len() as u32).to_be_bytes());
            bytes.extend_from_slice(value);
        }
        let mut input = Cursor::new(bytes);
        assert_eq!(
            read_control_frame(&mut input).unwrap(),
            Some(b"first".to_vec())
        );
        assert_eq!(
            read_control_frame(&mut input).unwrap(),
            Some(b"second".to_vec())
        );
        assert_eq!(read_control_frame(&mut input).unwrap(), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn invalid_stream_initialization_never_launches_or_releases_an_existing_identity() {
        let mut supervisor = Supervisor::default();
        for bytes in [Vec::new(), vec![0; MAX_HTML_BYTES + 1]] {
            assert!(supervisor
                .start_stream(Path::new("/must-not-execute"), &bytes)
                .is_err());
            assert!(supervisor.child.is_none());
            assert!(supervisor.unit.is_none());
        }
        assert!(supervisor.send_control(b"no admitted stream").is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn control_frames_keep_order_and_validate_before_dispatch() {
        use std::{io::Read, os::unix::net::UnixStream};
        let (writer, mut reader) = UnixStream::pair().unwrap();
        reader
            .set_read_timeout(Some(std::time::Duration::from_secs(1)))
            .unwrap();
        let mut writer = control::Writer::new(writer).unwrap();
        assert!(writer.send(&[]).is_err());
        assert!(writer.send(&vec![0; MAX_HTML_BYTES + 1]).is_err());
        let expected = vec![b"first frame".to_vec(), vec![b'x'; 256 * 1024]];
        let observed = expected.clone();
        let receiver = std::thread::spawn(move || {
            for value in observed {
                let mut header = [0; 4];
                reader.read_exact(&mut header).unwrap();
                assert_eq!(u32::from_be_bytes(header) as usize, value.len());
                let mut bytes = vec![0; value.len()];
                reader.read_exact(&mut bytes).unwrap();
                assert_eq!(bytes, value);
            }
        });
        for value in expected {
            writer.send(&value).unwrap();
        }
        receiver.join().unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn blocked_control_delivery_is_bounded_and_cannot_append_after_a_partial_frame() {
        use std::{
            io::Read,
            os::unix::net::UnixStream,
            time::{Duration, Instant},
        };
        let (writer, mut reader) = UnixStream::pair().unwrap();
        reader.set_nonblocking(true).unwrap();
        let mut writer = control::Writer::new(writer).unwrap();
        let payload = vec![b'x'; MAX_HTML_BYTES];
        let started = Instant::now();
        let mut failed = false;
        for _ in 0..8 {
            if writer.send(&payload).is_err() {
                failed = true;
                break;
            }
        }
        assert!(failed, "A parked reader must eventually apply backpressure");
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "Delivery may not wait indefinitely"
        );
        let mut bytes = [0; 8192];
        let mut received = 0;
        loop {
            match reader.read(&mut bytes) {
                Ok(0) => break,
                Ok(n) => received += n,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(error) => panic!("{error}"),
            }
        }
        assert!(received > 0);
        assert!(writer.send(b"must not follow an uncertain frame").is_err());
        assert_eq!(
            reader.read(&mut bytes).unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn disconnected_control_delivery_retires_the_channel() {
        use std::os::unix::net::UnixStream;
        let (writer, reader) = UnixStream::pair().unwrap();
        let mut writer = control::Writer::new(writer).unwrap();
        drop(reader);
        assert!(writer.send(b"first").is_err());
        assert!(writer.send(b"later").is_err());
    }

    #[test]
    fn runtime_identity_refuses_silent_namespace_fallback_and_privileges() {
        let status = "Uid:\t1000\t1000\t1000\t1000\nNoNewPrivs:\t1\n";
        assert!(verify_runtime_identity("net:[1]", "net:[2]", status, status).is_ok());
        assert!(verify_runtime_identity("net:[1]", "net:[1]", status, status).is_err());
        assert!(verify_runtime_identity(
            "net:[1]",
            "net:[2]",
            status,
            &status.replace("NoNewPrivs:\t1", "NoNewPrivs:\t0")
        )
        .is_err());
        assert!(verify_runtime_identity(
            "net:[1]",
            "net:[2]",
            status,
            &status.replace("1000", "0")
        )
        .is_err());
    }
    #[test]
    fn service_environment_cannot_disable_sandbox_or_enable_inspection() {
        let args = run_args("test.service", Path::new("/usr/bin/programmable-notes"));
        let unset = args
            .iter()
            .find(|a| a.starts_with("--property=UnsetEnvironment="))
            .expect("Service environment not sanitized");
        for name in [
            "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS",
            "WEBKIT_INSPECTOR_SERVER",
            "LD_PRELOAD",
            "LD_LIBRARY_PATH",
            "GTK_MODULES",
            "GIO_EXTRA_MODULES",
        ] {
            assert!(unset.split(['=', ' ']).any(|v| v == name));
        }
        assert!(args.iter().any(|a| a == "--property=LimitCORE=0"));
    }
    #[test]
    fn effective_limits_must_be_bounded_and_no_weaker_than_policy() {
        assert!(verify_values("536870912", "0", "25000 100000", "128").is_ok());
        assert!(verify_values("1000", "0", "10000 100000", "8").is_ok());
        for (memory, swap, cpu, tasks) in [
            ("max", "0", "25000 100000", "128"),
            ("536870912", "max", "25000 100000", "128"),
            ("536870912", "0", "max 100000", "128"),
            ("536870912", "0", "25001 100000", "128"),
            ("536870912", "0", "25000 100000", "129"),
            ("536870913", "0", "25000 100000", "128"),
            ("536870912", "0", "25000 0", "128"),
        ] {
            assert!(verify_values(memory, swap, cpu, tasks).is_err());
        }
    }
    #[test]
    fn preview_and_unknown_labels_never_authorized() {
        assert!(authorize("editor", false).is_ok());
        for label in ["preview", "editor", "", "editor-child", "*"] {
            assert!(authorize(label, true).is_err());
        }
        for label in ["preview", "editor-child", ""] {
            assert!(authorize(label, false).is_err());
        }
    }
    #[test]
    fn launcher_has_hard_boundaries_and_no_shell_or_author_arguments() {
        let args = run_args("generated.service", Path::new("/opt/notes app/bin"));
        for property in PROPERTIES {
            assert!(args.contains(&format!("--property={property}")));
        }
        assert_eq!(
            &args[args.len() - 2..],
            ["/opt/notes app/bin", "--preview-child"]
        );
        assert!(args.contains(&"--wait".into()));
        assert!(args.contains(&"--setenv=TAURI_WEBVIEW_AUTOMATION=false".into()));
        assert!(!args.iter().any(|a| a == "sh" || a == "-c"));
    }
    #[test]
    fn oversized_artifact_is_rejected_before_any_process_launch() {
        assert!(Supervisor::default()
            .start(Path::new("/nonexistent"), &"x".repeat(MAX_HTML_BYTES + 1))
            .unwrap_err()
            .contains("4 MiB"));
    }
    #[cfg(unix)]
    #[test]
    fn connection_reads_track_real_child_without_releasing_stop_identity() {
        let mut supervisor = Supervisor::default();
        assert!(!supervisor.connection_active().unwrap());
        supervisor.child = Some(
            Command::new("/bin/cat")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .spawn()
                .unwrap(),
        );
        assert!(supervisor.connection_active().unwrap());
        // NUL makes any accidental control invocation fail before reaching systemd.
        supervisor.unit = Some("retained\0cleanup-identity".into());
        drop(supervisor.child.as_mut().unwrap().stdin.take());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while supervisor.connection_active().unwrap() {
            assert!(
                std::time::Instant::now() < deadline,
                "Owned helper did not exit"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        // The identity was installed before the first ended result, not after it.
        let ended = supervisor.connection_active();
        let retained = supervisor.unit.take();
        assert!(!ended.unwrap());
        assert_eq!(retained.as_deref(), Some("retained\0cleanup-identity"));
        assert!(supervisor.child.is_some());
    }
}
