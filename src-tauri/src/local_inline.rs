//! Feature-gated fixed local feasibility probe, never an authored-code runtime.
use crate::{
    inline_fixture_geometry,
    inline_fixture_session::{Phase, Session},
    Host,
};
use gtk::prelude::*;
use std::{
    cell::RefCell,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, WebviewWindow};
use webkit2gtk::WebViewExt;

#[derive(Clone)]
pub struct Fixture(Arc<Mutex<Session>>);
impl Default for Fixture {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(Session::default())))
    }
}
struct Ui {
    socket: gtk::Socket,
    webkit: webkit2gtk::WebView,
}
thread_local! { static UI: RefCell<Option<Ui>> = const { RefCell::new(None) }; }
fn active(session: &Session) -> bool {
    matches!(session.phase, Phase::Starting | Phase::Running)
        && session.heartbeat.elapsed() < Duration::from_millis(300)
}
fn paint(fixture: &Fixture) {
    UI.with(|ui| {
        let ui = ui.borrow();
        let Some(ui) = ui.as_ref() else { return };
        let Ok(session) = fixture.0.lock() else {
            ui.socket.hide();
            return;
        };
        let allocation = ui.webkit.allocation();
        let slot = if active(&session)
            && ui.webkit.scale_factor() == 1
            && (ui.webkit.zoom_level() - 1.0).abs() < 0.001
        {
            session.rect.and_then(|rect| {
                inline_fixture_geometry::slot(rect, (allocation.width(), allocation.height()))
            })
        } else {
            None
        };
        if let Some(slot) = slot {
            ui.socket.set_margin_start(slot.x);
            ui.socket.set_margin_top(slot.y);
            ui.socket.show();
        } else {
            ui.socket.hide();
        }
    });
}
fn prepare(webkit: webkit2gtk::WebView, fixture: &Fixture) -> Result<u64, String> {
    UI.with(|ui| {
        if ui.borrow().is_none() {
            if webkit
                .display()
                .dynamic_cast::<gdkx11::X11Display>()
                .is_err()
            {
                return Err("Fixed probe requires X11".into());
            }
            let parent = webkit
                .parent()
                .and_then(|parent| parent.downcast::<gtk::Box>().ok())
                .ok_or("Unexpected editor parent")?;
            let position = parent
                .children()
                .iter()
                .position(|child| child == webkit.upcast_ref::<gtk::Widget>())
                .ok_or("Editor position missing")?;
            let (expand, fill, padding, pack) = parent.query_child_packing(&webkit);
            if pack != gtk::PackType::Start {
                return Err("Unexpected editor packing".into());
            }
            let overlay = gtk::Overlay::new();
            // Strong WebView clone survives reparenting. The existing editor stays the main child.
            parent.remove(&webkit);
            overlay.add(&webkit);
            parent.pack_start(&overlay, expand, fill, padding);
            parent.reorder_child(&overlay, position as i32);
            let socket = gtk::Socket::new();
            socket.set_halign(gtk::Align::Start);
            socket.set_valign(gtk::Align::Start);
            socket.set_size_request(300, 120);
            socket.set_no_show_all(true);
            socket.connect_plug_removed(|_| true);
            overlay.add_overlay(&socket);
            overlay.show_all();
            socket.realize();
            socket.hide();
            *ui.borrow_mut() = Some(Ui { socket, webkit });
            let lease = fixture.clone();
            gtk::glib::timeout_add_local(Duration::from_millis(50), move || {
                paint(&lease);
                gtk::glib::ControlFlow::Continue
            });
        }
        Ok(ui.borrow().as_ref().unwrap().socket.id() as u64)
    })
}
fn authorize(window: &WebviewWindow, host: &Host) -> Result<(), String> {
    preview_policy::authorize(window.label(), host.child)?;
    if !cfg!(feature = "custom-protocol") {
        return Err("Fixed probe requires embedded assets".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn native_inline_start(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    fixture: tauri::State<'_, Fixture>,
    generation: u64,
) -> Result<String, String> {
    authorize(&window, &host)?;
    let fixture = fixture.inner().clone();
    {
        let mut session = fixture.0.lock().map_err(|_| "Fixture poisoned")?;
        session.begin(generation)?;
    }
    let executable = std::env::current_exe()
        .map_err(|_| "Fixture executable unavailable")?
        .with_file_name("pn-local-inline-fixture");
    let (send, receive) = std::sync::mpsc::channel();
    let ui_fixture = fixture.clone();
    window
        .with_webview(move |webview| {
            let _ = send.send(prepare(webview.inner(), &ui_fixture));
        })
        .map_err(|error| error.to_string())?;
    let supervisor = host.supervisor.clone();
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let xid = receive
            .recv_timeout(Duration::from_secs(3))
            .map_err(|_| "Fixture UI preparation timed out")??;
        let mut supervisor = supervisor.lock().map_err(|_| "Supervisor poisoned")?;
        {
            let session = fixture.0.lock().map_err(|_| "Fixture poisoned")?;
            if session.generation != generation || session.phase != Phase::Starting {
                return Err("Fixed start cancelled".into());
            }
        }
        if app
            .state::<crate::updates::Updates>()
            .installing
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err("Update in progress".into());
        }
        let result = supervisor.start(&executable, &xid.to_string());
        let mut session = fixture.0.lock().map_err(|_| "Fixture poisoned")?;
        session.finish_start(generation, result.is_ok());
        result
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub fn native_inline_layout(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    fixture: tauri::State<'_, Fixture>,
    generation: u64,
    sequence: u64,
    rect: Option<[f64; 6]>,
) -> Result<(), String> {
    authorize(&window, &host)?;
    let fixture = fixture.inner().clone();
    {
        let mut session = fixture.0.lock().map_err(|_| "Fixture poisoned")?;
        session.layout(generation, sequence, rect)?;
    }
    window
        .with_webview(move |_| paint(&fixture))
        .map_err(|error| error.to_string())
}
#[tauri::command]
pub async fn native_inline_stop(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    fixture: tauri::State<'_, Fixture>,
    generation: u64,
) -> Result<(), String> {
    authorize(&window, &host)?;
    let fixture = fixture.inner().clone();
    {
        let mut session = fixture.0.lock().map_err(|_| "Fixture poisoned")?;
        if !session.stop(generation)? {
            return Ok(());
        }
    }
    let hide = fixture.clone();
    // Display dispatch failure must never skip owned service cleanup.
    let _ = window.with_webview(move |_| paint(&hide));
    let supervisor = host.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = supervisor.lock().map_err(|_| "Supervisor poisoned")?.stop();
        let mut session = fixture.0.lock().map_err(|_| "Fixture poisoned")?;
        session.finish_stop(generation, result.is_ok());
        result
    })
    .await
    .map_err(|error| error.to_string())?
}
