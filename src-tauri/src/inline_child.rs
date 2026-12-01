//! One admitted service, many guarded native views, no renderer-to-host authority.
use crate::{
    inline_protocol::{self, Change, Registry},
    preview_activation, preview_browser_guards,
};
use gtk::prelude::*;
use std::{
    collections::BTreeMap,
    io::Write,
    os::fd::{AsFd, AsRawFd},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::Duration,
};
use webkit2gtk::{DownloadExt, WebContextExt, WebViewExt};
use wry::{NewWindowResponse, WebView, WebViewBuilder, WebViewBuilderExtUnix, WebViewExtUnix};

struct View {
    webview: WebView,
    plug: gtk::Plug,
}
impl Drop for View {
    fn drop(&mut self) {
        // Native widget destruction cannot wait for an authored beforeunload handler.
        self.webview.webview().stop_loading();
        self.plug.close();
    }
}
fn attach(
    xid: u64,
    html: &str,
    width: u32,
    height: u32,
) -> Result<View, Box<dyn std::error::Error>> {
    let plug = gtk::Plug::new(xid as _);
    plug.set_default_size(width as i32, height as i32);
    plug.realize();
    let webview = WebViewBuilder::new()
        .with_focused(false)
        .with_incognito(true)
        .with_devtools(false)
        .with_navigation_handler(|url| url.as_str() == "about:blank")
        .with_download_started_handler(|_, _| false)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        // No HTML, initialization script, IPC handler or custom scheme before guards.
        .build_gtk(&plug)?;
    let webkit = webview.webview();
    preview_activation::Activation::default().run(
        true,
        || {
            preview_browser_guards::install(&webkit)?;
            // A live launcher does not prove a live WebKit process. Retire the
            // document service on native renderer loss; the host observes ended
            // connection and keeps cleanup ownership before allowing recovery.
            webkit.connect_web_process_terminated(|_, _| gtk::main_quit());
            webkit
                .context()
                .ok_or("Inline context unavailable")?
                .connect_download_started(|_, download| download.cancel());
            Ok::<_, Box<dyn std::error::Error>>(())
        },
        || {
            webview.load_html(html)?;
            Ok(())
        },
    )?;
    plug.show_all();
    Ok(View { webview, plug })
}

fn control_input() -> std::io::Result<(std::fs::File, std::fs::File)> {
    let input = std::fs::File::from(std::io::stdin().as_fd().try_clone_to_owned()?);
    let receipts = input.try_clone()?;
    // Keep the duplex endpoint only in trusted native code. WebKit subprocesses
    // inherit /dev/null as stdin and cannot inherit either CLOEXEC duplicate.
    let null = std::fs::File::open("/dev/null")?;
    if unsafe { libc::dup2(null.as_raw_fd(), 0) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    for file in [&input, &receipts] {
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETFD) } & libc::FD_CLOEXEC == 0 {
            return Err(std::io::Error::other(
                "Inline control descriptor is inheritable",
            ));
        }
    }
    Ok((input, receipts))
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    // The parent releases this first frame only after effective policy admission.
    let (mut input, mut receipts) = control_input()?;
    let initial =
        preview_policy::read_control_frame(&mut input)?.ok_or("Missing inline admission")?;
    let initial = inline_protocol::decode(&initial)?;
    let mut registry = Registry::default();
    registry.accept(&initial)?;
    gtk::init()?;
    // One queued update plus one reader update, each <=4MiB. Blocking this reader
    // creates bounded host backpressure; it cannot queue unlimited GTK callbacks.
    let (send, receive) = mpsc::sync_channel(1);
    let alive = Arc::new(AtomicBool::new(true));
    let reading = alive.clone();
    std::thread::spawn(move || {
        while let Ok(Some(bytes)) = preview_policy::read_control_frame(&mut input) {
            let Ok(update) = inline_protocol::decode(&bytes) else {
                break;
            };
            if send.send(update).is_err() {
                break;
            }
        }
        reading.store(false, Ordering::SeqCst);
    });
    // Acknowledge GTK/reader initialization before the host may send large HTML.
    // The full-duplex stdin endpoint is owned only by this native process; no
    // authored IPC/title/message can write these fixed sequence receipts.
    receipts.write_all(&initial.sequence.to_be_bytes())?;
    let mut views = BTreeMap::<u32, View>::new();
    gtk::glib::timeout_add_local(Duration::from_millis(16), move || {
        let retire = || {
            gtk::main_quit();
            gtk::glib::ControlFlow::Break
        };
        if !alive.load(Ordering::SeqCst) {
            views.clear();
            return retire();
        }
        match receive.try_recv() {
            Ok(update) => {
                let sequence = update.sequence;
                if registry.accept(&update).is_err() {
                    views.clear();
                    return retire();
                }
                for change in update.changes {
                    match change {
                        Change::Detach { id } => {
                            views.remove(&id);
                        }
                        Change::Attach {
                            id,
                            xid,
                            html,
                            width,
                            height,
                        } => match attach(xid, &html, width, height) {
                            Ok(view) => {
                                views.insert(id, view);
                            }
                            Err(_) => {
                                views.clear();
                                return retire();
                            }
                        },
                    }
                }
                // Guards and native publication returned for every attach. This
                // is not a DOM/render acknowledgement from authored code.
                if receipts.write_all(&sequence.to_be_bytes()).is_err() {
                    views.clear();
                    return retire();
                }
            }
            Err(mpsc::TryRecvError::Disconnected) => {
                views.clear();
                return retire();
            }
            Err(mpsc::TryRecvError::Empty) => {}
        }
        gtk::glib::ControlFlow::Continue
    });
    gtk::main();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn control_descriptors_do_not_survive_subprocess_exec() {
        use std::process::{Command, Stdio};
        const CHILD: &str = "PN_CONTROL_DESCRIPTOR_TEST";
        if std::env::var(CHILD).ok().as_deref() == Some("1") {
            let (input, receipts) = control_input().unwrap();
            assert_eq!(
                std::fs::read_link("/proc/self/fd/0").unwrap(),
                std::path::Path::new("/dev/null")
            );
            assert!(Command::new("/usr/bin/python3").args(["-c", "import os,sys; assert os.readlink('/proc/self/fd/0')=='/dev/null'; assert all(not os.path.exists('/proc/self/fd/'+fd) for fd in sys.argv[1:])"])
                .arg(input.as_raw_fd().to_string()).arg(receipts.as_raw_fd().to_string()).stdin(Stdio::inherit()).status().unwrap().success());
            return;
        }
        assert!(Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "inline_child::tests::control_descriptors_do_not_survive_subprocess_exec",
                "--nocapture"
            ])
            .env(CHILD, "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .status()
            .unwrap()
            .success());
    }
}
