//! Fixed GtkSocket/Plug diagnostic, not the product or a document-authority service.
#[cfg(not(target_os = "linux"))]
compile_error!("The fixed inline diagnostic requires Linux/X11");

use gtk::prelude::*;
use std::{cell::RefCell, rc::Rc};
mod fixed_child;
use fixed_child::{child, BUILD_EVIDENCE};

fn start_failure(error: &str) -> &'static str {
    match error {
        "Preview resource unit did not become active" | "Preview process is not active" => "unit_not_active",
        "Preview network namespace is not isolated; systemd may have silently skipped PrivateNetwork" => "network_not_isolated",
        "Preview NoNewPrivileges is not active" | "Preview must run as the same non-root desktop user" => "privileges_missing",
        "memory.max is not bounded" | "pids.max is not bounded" | "Invalid cpu.max"
        | "cpu.max is not bounded" | "Invalid cpu.max period"
        | "Effective cgroup limits exceed preview policy" => "invalid_limits",
        "Resource-isolated preview rejected input" => "input_rejected",
        _ => "unknown",
    }
}

fn host() -> Result<(), Box<dyn std::error::Error>> {
    gtk::init()?;
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_title("Fixed inline React guarded v2 diagnostic");
    window.set_default_size(640, 500);
    let fixed = gtk::Fixed::new();
    window.add(&fixed);
    let editor = gtk::Entry::new();
    editor.set_text("TRUSTED EDITOR INPUT");
    editor.connect_changed(|entry| {
        let bounded: String = entry.text().chars().take(100).collect();
        println!("HOST_ENTRY {bounded}");
    });
    fixed.put(&editor, 20, 10);
    let viewport = gtk::Socket::new();
    viewport.set_size_request(300, 120);
    fixed.put(&viewport, 20, 70);
    let below = gtk::Label::new(Some("TRUSTED TEXT BELOW; child must clip at 300 x 120"));
    fixed.put(&below, 20, 210);
    let supervisor = Rc::new(RefCell::new(preview_policy::Supervisor::default()));
    let stop = gtk::Button::with_label("Stop child");
    fixed.put(&stop, 20, 260);
    let button_supervisor = supervisor.clone();
    stop.connect_clicked(move |_| {
        println!(
            "HOST_BUTTON_STOP {:?}",
            button_supervisor.borrow_mut().stop()
        )
    });
    let close_supervisor = supervisor.clone();
    window.connect_delete_event(move |_, _| {
        println!("HOST_CLOSE_STOP {:?}", close_supervisor.borrow_mut().stop());
        gtk::main_quit();
        gtk::glib::Propagation::Proceed
    });
    window.show_all();
    let xid = viewport.id();
    let host_xid = window
        .window()
        .ok_or("Host native window missing")?
        .dynamic_cast::<gdkx11::X11Window>()
        .map_err(|_| "Host is not X11")?
        .xid();
    println!(
        "HOST_READY pid={} trusted_parent={xid} host_xid={host_xid}",
        std::process::id()
    );
    let executable = std::env::current_exe()?;
    println!("HOST_SUPERVISOR_START");
    let started = supervisor.borrow_mut().start(&executable, &xid.to_string());
    let unit = match started {
        Ok(unit) => unit,
        Err(error) => {
            println!("HOST_START_FAILURE {}", start_failure(&error));
            return Err(error.into());
        }
    };
    println!("HOST_UNIT {unit}");
    gtk::main();
    supervisor.borrow_mut().stop()?;
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Public immutable build provenance only; inspection needs no native execution.
    std::hint::black_box(BUILD_EVIDENCE);
    // This fixed guest profile has no root or owner-desktop mode.
    if unsafe { libc::getuid() } != 1001 || unsafe { libc::geteuid() } != 1001 {
        return Err("Fixed diagnostic requires fixture UID 1001".into());
    }
    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    match arguments.as_slice() {
        [] => host(),
        [argument] if argument == "--preview-child" => child(),
        _ => Err("Fixed diagnostic accepts no caller payload or options".into()),
    }
}
