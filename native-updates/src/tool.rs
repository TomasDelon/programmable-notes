//! Fixed read-only Debian inspection tools. No renderer command/path authority.
use std::{
    io,
    path::Path,
    process::{Command, Output},
    time::Duration,
};

pub(super) enum Tool<'a> {
    Inspect(&'a Path),
    InstalledVersion,
    Compare {
        candidate: &'a str,
        installed: &'a str,
    },
}
impl Tool<'_> {
    fn command(self) -> Command {
        let mut command = match self {
            Self::Inspect(path) => {
                let mut command = Command::new("/usr/bin/dpkg-deb");
                command
                    .arg("--field")
                    .arg(path)
                    .args(["Package", "Version", "Architecture"]);
                command
            }
            Self::InstalledVersion => {
                let mut command = Command::new("/usr/bin/dpkg-query");
                command.args([
                    "--show",
                    "--showformat=${Status}\n${Version}\n${Architecture}\n",
                    "programmable-notes",
                ]);
                command
            }
            Self::Compare {
                candidate,
                installed,
            } => {
                let mut command = Command::new("/usr/bin/dpkg");
                command.args(["--compare-versions", candidate, "gt", installed]);
                command
            }
        };
        command
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .stdin(std::process::Stdio::null());
        command
    }
    #[cfg(target_os = "linux")]
    pub(super) fn inspect_snapshot(file: std::fs::File) -> io::Result<Output> {
        let mut command = Tool::Inspect(Path::new("/dev/stdin")).command();
        command.stdin(file);
        capture(command, Duration::from_secs(10))
    }
    pub(super) fn run(self) -> io::Result<Output> {
        capture(self.command(), Duration::from_secs(10))
    }
}
#[cfg(not(target_os = "linux"))]
fn capture(_command: Command, _budget: Duration) -> io::Result<Output> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "Debian inspection requires Linux.",
    ))
}

#[cfg(target_os = "linux")]
const MAX_STDOUT: usize = 4096;

#[cfg(target_os = "linux")]
fn remaining_budget(budget: Duration, elapsed: Duration) -> io::Result<Duration> {
    budget
        .checked_sub(elapsed)
        .filter(|value| !value.is_zero())
        .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "Local inspection deadline."))
}

#[cfg(target_os = "linux")]
fn capture(command: Command, budget: Duration) -> io::Result<Output> {
    capture_until(command, budget, || false)
}

#[cfg(target_os = "linux")]
struct OwnedChild {
    child: std::process::Child,
    cleanup_started: bool,
}
#[cfg(target_os = "linux")]
impl OwnedChild {
    fn exited(&self) -> io::Result<bool> {
        // SAFETY: zero is a valid initial siginfo_t; waitid writes this live
        // value. WNOWAIT preserves our unreaped leader/PID until group cleanup.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let result = unsafe {
            libc::waitid(
                libc::P_PID,
                self.child.id(),
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if result != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: successful waitid initializes the SIGCHLD fields (zero if no exit).
        Ok(unsafe { info.si_pid() } != 0)
    }
    fn finish(&mut self) -> io::Result<std::process::ExitStatus> {
        if self.cleanup_started {
            return Err(io::Error::other(
                "Local tool cleanup was already attempted.",
            ));
        }
        self.cleanup_started = true;
        // The child is its own group leader and has not been reaped. Its PID
        // cannot be reused before this signal; never signal an arbitrary PID.
        // SAFETY: this negative ID identifies only our newly spawned group.
        let signalled = unsafe { libc::kill(-(self.child.id() as libc::pid_t), libc::SIGKILL) };
        let failure = if signalled != 0 {
            let error = io::Error::last_os_error();
            (error.raw_os_error() != Some(libc::ESRCH)).then_some(error)
        } else {
            None
        };
        if failure.is_some() {
            let _ = self.child.kill();
        }
        let status = self.child.wait();
        if let Some(error) = failure {
            return Err(error);
        }
        status
    }
}
#[cfg(target_os = "linux")]
impl Drop for OwnedChild {
    fn drop(&mut self) {
        if !self.cleanup_started {
            let _ = self.finish();
        }
    }
}

#[cfg(target_os = "linux")]
fn capture_until(
    mut command: Command,
    budget: Duration,
    cancelled: impl Fn() -> bool,
) -> io::Result<Output> {
    use std::{
        io::Read,
        os::{fd::AsRawFd, unix::process::CommandExt},
        process::Stdio,
        time::Instant,
    };
    let started = Instant::now();
    if budget.is_zero() {
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "Local inspection was not admitted.",
        ));
    }
    if cancelled() {
        return Err(io::Error::new(
            io::ErrorKind::Interrupted,
            "Local inspection cancelled.",
        ));
    }
    command
        .process_group(0)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut owned = OwnedChild {
        child: command.spawn()?,
        cleanup_started: false,
    };
    let result = (|| {
        let mut stdout = owned
            .child
            .stdout
            .take()
            .ok_or_else(|| io::Error::other("Missing local tool output."))?;
        // SAFETY: stdout owns this live pipe; preserve existing flags and make
        // reads nonblocking so neither a child nor its descendants control EOF waits.
        let flags = unsafe { libc::fcntl(stdout.as_raw_fd(), libc::F_GETFL) };
        if flags < 0
            || unsafe { libc::fcntl(stdout.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK) }
                < 0
        {
            return Err(io::Error::last_os_error());
        }
        let mut bytes = Vec::new();
        let mut eof = false;
        loop {
            if cancelled() {
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "Local inspection cancelled.",
                ));
            }
            let remaining = remaining_budget(budget, started.elapsed())?;
            if !eof {
                let mut chunk = [0; 1024];
                match stdout.read(&mut chunk) {
                    Ok(0) => eof = true,
                    Ok(count) => {
                        if count > MAX_STDOUT - bytes.len() {
                            return Err(io::Error::other("Local inspection output limit."));
                        }
                        bytes.extend_from_slice(&chunk[..count]);
                        continue;
                    }
                    Err(error)
                        if error.kind() == io::ErrorKind::WouldBlock
                            || error.kind() == io::ErrorKind::Interrupted => {}
                    Err(error) => return Err(error),
                }
            }
            if owned.exited()? && eof {
                if cancelled() {
                    return Err(io::Error::new(
                        io::ErrorKind::Interrupted,
                        "Local inspection cancelled.",
                    ));
                }
                remaining_budget(budget, started.elapsed())?;
                return Ok(bytes);
            }
            std::thread::sleep(remaining.min(Duration::from_millis(5)));
        }
    })();
    // Also kill ordinary helper descendants after a successful leader exit.
    // Only the leader can be reaped here; group escape/uninterruptible kernel I/O
    // is not containment or a hard real-time termination guarantee.
    let status = owned.finish()?;
    result.map(|stdout| Output {
        status,
        stdout,
        stderr: Vec::new(),
    })
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::{fs, os::unix::process::CommandExt, time::Instant};

    fn fixture(code: &str) -> Command {
        let mut command = Command::new("/usr/bin/python3");
        command.args(["-I", "-B", "-c", code]);
        command
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .stdin(std::process::Stdio::null());
        command
    }

    fn recorded_processes(path: &Path) -> Vec<u32> {
        fs::read_to_string(path)
            .unwrap()
            .split_whitespace()
            .map(|part| part.parse().unwrap())
            .collect()
    }
    fn fixture_terminated(pid: u32, budget: Duration) -> bool {
        let deadline = Instant::now() + budget;
        loop {
            match fs::read_to_string(format!("/proc/{pid}/stat")) {
                Ok(stat) => {
                    if matches!(
                        stat.rsplit_once(')').unwrap().1.split_whitespace().next(),
                        Some("Z" | "X")
                    ) {
                        return true;
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => return true,
                Err(error) => panic!("Owned fixture observation failed: {error}"),
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    fn no_running_fixture(pid: u32) {
        assert!(
            fixture_terminated(pid, Duration::from_millis(500)),
            "Owned fixture must not remain running"
        );
    }
    fn assert_leader_reaped(pid: u32) {
        assert!(
            !Path::new(&format!("/proc/{pid}")).exists(),
            "Owned leader must be reaped"
        );
    }

    #[test]
    fn stalled_owned_fixture_must_not_outlive_its_inspection_budget() {
        let command = fixture("import time;time.sleep(0.2)");
        let started = Instant::now();
        let result = capture(command, Duration::from_millis(30));
        assert!(
            result.is_err(),
            "A stalled inspection must fail, not finish after its deadline: {:?}",
            started.elapsed()
        );
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn completion_at_the_exact_deadline_is_not_an_admitted_success() {
        let budget = Duration::from_millis(30);
        assert_eq!(
            remaining_budget(budget, budget - Duration::from_nanos(1)).unwrap(),
            Duration::from_nanos(1)
        );
        assert_eq!(
            remaining_budget(budget, budget).unwrap_err().kind(),
            io::ErrorKind::TimedOut
        );
        assert_eq!(
            remaining_budget(budget, budget + Duration::from_nanos(1))
                .unwrap_err()
                .kind(),
            io::ErrorKind::TimedOut
        );
    }

    #[test]
    fn fixed_tools_preserve_exact_executables_arguments_and_environment() {
        let cases = [
            (
                Tool::Inspect(Path::new("/synthetic/package.deb")),
                "/usr/bin/dpkg-deb",
                vec![
                    "--field",
                    "/synthetic/package.deb",
                    "Package",
                    "Version",
                    "Architecture",
                ],
            ),
            (
                Tool::InstalledVersion,
                "/usr/bin/dpkg-query",
                vec![
                    "--show",
                    "--showformat=${Status}\n${Version}\n${Architecture}\n",
                    "programmable-notes",
                ],
            ),
            (
                Tool::Compare {
                    candidate: "1.2.3",
                    installed: "1.2.2",
                },
                "/usr/bin/dpkg",
                vec!["--compare-versions", "1.2.3", "gt", "1.2.2"],
            ),
        ];
        for (tool, executable, args) in cases {
            let command = tool.command();
            assert_eq!(command.get_program(), executable);
            assert_eq!(command.get_args().collect::<Vec<_>>(), args);
            assert_eq!(
                command.get_envs().collect::<Vec<_>>(),
                vec![(
                    std::ffi::OsStr::new("PATH"),
                    Some(std::ffi::OsStr::new("/usr/bin:/bin"))
                )]
            );
        }
    }

    #[test]
    fn stdout_cap_accepts_exact_boundary_and_refuses_one_extra_byte() {
        for count in [0, MAX_STDOUT, MAX_STDOUT + 1] {
            let command = fixture(&format!("import os;os.write(1,b'x'*{count})"));
            let result = capture(command, Duration::from_secs(2));
            if count <= MAX_STDOUT {
                let output = result.unwrap();
                assert!(output.status.success());
                assert_eq!(output.stdout, vec![b'x'; count]);
                assert!(output.stderr.is_empty());
            } else {
                assert!(result.unwrap_err().to_string().contains("output limit"));
            }
        }
    }

    #[test]
    fn nonzero_exit_is_not_promoted_and_stderr_cannot_fill_a_pipe() {
        let output = capture(
            fixture("import os;os.write(2,b'x'*4194304);os.write(1,b'ok');os._exit(7)"),
            Duration::from_secs(2),
        )
        .unwrap();
        assert_eq!(output.status.code(), Some(7));
        assert_eq!(output.stdout, b"ok");
        assert!(output.stderr.is_empty());
    }

    #[test]
    fn continuous_stdout_flood_fails_without_unbounded_capture() {
        let started = Instant::now();
        let error = capture(
            fixture("import os\nwhile True: os.write(1,b'x'*1024)"),
            Duration::from_secs(2),
        )
        .unwrap_err();
        assert!(error.to_string().contains("output limit"));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn zero_deadline_does_not_spawn_and_late_exit_cannot_be_success() {
        let root = tempfile::tempdir().unwrap();
        let marker = root.path().join("must-not-exist");
        let mut command = fixture("import sys;open(sys.argv[1],'x').close()");
        command.arg(&marker);
        assert_eq!(
            capture(command, Duration::ZERO).unwrap_err().kind(),
            io::ErrorKind::TimedOut
        );
        assert!(!marker.exists());
    }

    #[test]
    fn deadline_cleans_stalled_leader_and_ordinary_pipe_holding_descendant() {
        for leader_exits in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let record = root.path().join("pids");
            let mut command = fixture("import os,time,sys\nchild=os.fork()\nif child==0:\n time.sleep(10);os._exit(0)\nwith open(sys.argv[1],'x') as f:f.write(str(os.getpid())+' '+str(child))\nif sys.argv[2]=='exit':os._exit(0)\ntime.sleep(10)");
            command
                .arg(&record)
                .arg(if leader_exits { "exit" } else { "wait" });
            let error = capture(command, Duration::from_millis(200)).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::TimedOut);
            let pids = recorded_processes(&record);
            assert_leader_reaped(pids[0]);
            // Grandchildren are reparented by Linux; we verify terminated state,
            // not that this non-subreaper can reap another process's children.
            no_running_fixture(pids[1]);
        }
    }

    #[test]
    fn success_also_cleans_an_ordinary_descendant_that_closed_stdout() {
        let root = tempfile::tempdir().unwrap();
        let record = root.path().join("pids");
        let mut command = fixture("import os,time,sys\nchild=os.fork()\nif child==0:\n os.close(1);time.sleep(10);os._exit(0)\nwith open(sys.argv[1],'x') as f:f.write(str(os.getpid())+' '+str(child))\nos._exit(0)");
        command.arg(&record);
        assert!(capture(command, Duration::from_secs(2))
            .unwrap()
            .status
            .success());
        let pids = recorded_processes(&record);
        assert_leader_reaped(pids[0]);
        no_running_fixture(pids[1]);
    }

    #[test]
    fn descendant_oracle_rejects_a_leader_only_kill_without_waiting_for_natural_exit() {
        let root = tempfile::tempdir().unwrap();
        let record = root.path().join("pids");
        let mut command = fixture("import os,time,sys\nchild=os.fork()\nif child==0:\n time.sleep(10);os._exit(0)\nwith open(sys.argv[1],'x') as f:f.write(str(os.getpid())+' '+str(child))\ntime.sleep(10)");
        command.arg(&record).process_group(0);
        let mut owned = OwnedChild {
            child: command.spawn().unwrap(),
            cleanup_started: false,
        };
        let deadline = Instant::now() + Duration::from_secs(2);
        while !fs::read_to_string(&record).is_ok_and(|value| value.split_whitespace().count() == 2)
        {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        }
        let pids = recorded_processes(&record);
        // Deliberately bad cleanup, but keep the leader unreaped so the correct
        // guard can always clean this same owned group even if assertions fail.
        owned.child.kill().unwrap();
        assert!(
            !fixture_terminated(pids[1], Duration::from_millis(500)),
            "Oracle must reject leader-only cleanup before the ten-second natural exit"
        );
        owned.finish().unwrap();
        assert_leader_reaped(pids[0]);
        no_running_fixture(pids[1]);
    }

    #[test]
    fn cancellation_and_unwind_clean_only_the_owned_group() {
        for unwind in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let record = root.path().join("pid");
            let mut unrelated = fixture("import time;time.sleep(2)");
            unrelated.process_group(0);
            let mut unrelated = OwnedChild {
                child: unrelated.spawn().unwrap(),
                cleanup_started: false,
            };
            let mut command = fixture("import os,time,sys\nwith open(sys.argv[1],'x') as f:f.write(str(os.getpid()))\ntime.sleep(2)");
            command.arg(&record);
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                capture_until(command, Duration::from_secs(2), || {
                    if !fs::read_to_string(&record).is_ok_and(|value| value.parse::<u32>().is_ok())
                    {
                        return false;
                    }
                    assert!(!unwind, "Synthetic caller unwind");
                    true
                })
            }));
            if unwind {
                assert!(result.is_err());
            } else {
                assert_eq!(
                    result.unwrap().unwrap_err().kind(),
                    io::ErrorKind::Interrupted
                );
            }
            assert_leader_reaped(recorded_processes(&record)[0]);
            assert!(
                !unrelated.exited().unwrap(),
                "Unrelated fixture must remain untouched"
            );
            unrelated.finish().unwrap();
        }
    }
}
