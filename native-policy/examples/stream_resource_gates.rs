//! Trusted OS-only stream/Stop probe. No GTK, application or authored code.
use preview_policy::{read_control_frame, Supervisor, MAX_HTML_BYTES};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    os::{fd::AsFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
fn runtime() -> PathBuf {
    PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR").expect("Desktop runtime directory required"))
}
fn marker(nonce: &str) -> PathBuf {
    runtime().join(format!("pn-preview-stream-{nonce}"))
}
fn child() {
    let mut input = std::fs::File::from(io::stdin().as_fd().try_clone_to_owned().unwrap());
    let mut receipts = input.try_clone().unwrap();
    let Some(initial) = read_control_frame(&mut input).unwrap() else {
        return;
    };
    let nonce = std::str::from_utf8(&initial).unwrap();
    assert!(
        !nonce.is_empty()
            && nonce.len() <= 64
            && nonce
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'-')
    );
    let mut receipt = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(marker(nonce))
        .unwrap();
    receipt.write_all(b"first\n").unwrap();
    receipt.sync_data().unwrap();
    receipts.write_all(&1u64.to_be_bytes()).unwrap();
    assert_eq!(
        read_control_frame(&mut input).unwrap().as_deref(),
        Some(b"second".as_slice())
    );
    receipt.write_all(b"second\n").unwrap();
    receipt.sync_data().unwrap();
    receipts.write_all(&2u64.to_be_bytes()).unwrap();
    assert_eq!(
        read_control_frame(&mut input).unwrap().as_deref(),
        Some(b"park".as_slice())
    );
    receipt.write_all(b"park\n").unwrap();
    receipt.sync_data().unwrap();
    receipts.write_all(&3u64.to_be_bytes()).unwrap();
    thread::sleep(Duration::from_secs(120));
}
fn wait_receipt(path: &Path, expected: &[u8]) {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if fs::read(path).is_ok_and(|bytes| bytes == expected) {
            return;
        }
        assert!(Instant::now() < deadline, "Fixed stream receipt deadline");
        thread::sleep(Duration::from_millis(5));
    }
}
fn absent(unit: &str) -> bool {
    Command::new("systemctl")
        .args(["--user", "show", "--property=LoadState", "--value", unit])
        .output()
        .is_ok_and(|output| String::from_utf8_lossy(&output.stdout).trim() == "not-found")
}
fn run(
    supervisor: &mut Supervisor,
    launched: &mut Option<String>,
    fail_after_start: bool,
) -> Result<(), String> {
    let nonce = format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let path = marker(&nonce);
    assert!(!path.exists());
    let unit = supervisor.start_stream(&std::env::current_exe().unwrap(), nonce.as_bytes())?;
    *launched = Some(unit.clone());
    assert!(!fail_after_start, "Fixed injected post-admission failure");
    supervisor.wait_control_applied(1)?;
    wait_receipt(&path, b"first\n");
    supervisor.send_control(b"second")?;
    supervisor.wait_control_applied(2)?;
    wait_receipt(&path, b"first\nsecond\n");
    supervisor.send_control(b"park")?;
    supervisor.wait_control_applied(3)?;
    wait_receipt(&path, b"first\nsecond\npark\n");
    let start = Instant::now();
    assert!(supervisor
        .send_control(&vec![b'x'; MAX_HTML_BYTES])
        .is_err());
    assert!(start.elapsed() < Duration::from_secs(1));
    assert!(supervisor.send_control(b"must not append").is_err());
    let start = Instant::now();
    supervisor.stop()?;
    let stopped = start.elapsed();
    assert!(stopped < Duration::from_secs(3));
    let deadline = Instant::now() + Duration::from_secs(3);
    while !absent(&unit) {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(10));
    }
    println!("PASS: admitted framed stream; acknowledged fixed messages; backpressure retired delivery; Stop {:.3}s; unit absent; no GTK/app/guest/authored code",stopped.as_secs_f64());
    Ok(())
}
fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args == ["--preview-child"] {
        child();
        return;
    }
    let fail_after_start = args == ["--fail-after-start"];
    assert!(
        args.is_empty() || fail_after_start,
        "No caller payload or options"
    );
    let mut supervisor = Supervisor::default();
    let mut launched = None;
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        run(&mut supervisor, &mut launched, fail_after_start)
    }));
    // A failed assertion must not bypass exact owned-service cleanup.
    let cleanup = supervisor.stop();
    if let Some(unit) = launched {
        let deadline = Instant::now() + Duration::from_secs(3);
        while !absent(&unit) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        if !absent(&unit) {
            eprintln!("Owned stream unit cleanup was not confirmed");
            std::process::exit(2);
        }
        println!("OWNED_STREAM_CLEANUP_CONFIRMED");
    }
    match outcome {
        Ok(result) => {
            if let Err(error) = result.and(cleanup) {
                eprintln!("Stream resource probe refused: {error}");
                std::process::exit(2);
            }
        }
        Err(payload) => {
            if cleanup.is_err() {
                eprintln!("Owned stream cleanup failed during probe failure");
            }
            std::panic::resume_unwind(payload);
        }
    }
}
