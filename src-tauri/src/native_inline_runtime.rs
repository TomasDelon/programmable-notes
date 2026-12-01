//! Optional same-window authored runtime. One document owns the existing Supervisor.
use crate::{
    inline_fixture_session::{Phase, Session},
    inline_geometry,
    inline_protocol::{self, Change, Registry, Update},
    Host,
};
use gtk::prelude::*;
use std::{
    cell::RefCell,
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, WebviewWindow};
use webkit2gtk::WebViewExt;

struct State {
    lifecycle: Session,
    registry: Registry,
    wire_sequence: u64,
    next_id: u32,
    frames: BTreeMap<u32, Option<[f64; 10]>>,
}
impl Default for State {
    fn default() -> Self {
        Self {
            lifecycle: Session::default(),
            registry: Registry::default(),
            wire_sequence: 0,
            next_id: 0,
            frames: BTreeMap::new(),
        }
    }
}
#[derive(Clone, Default)]
pub struct Runtime(Arc<Mutex<State>>, Arc<std::sync::atomic::AtomicBool>);
struct AttachmentPermit(Arc<std::sync::atomic::AtomicBool>);
impl Drop for AttachmentPermit {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}
impl Runtime {
    // Reserve before moving any HTML into the blocking pool. Stop/status/layout do
    // not need this permit, so an admitted attachment cannot queue or block cleanup.
    fn reserve_attachment(&self) -> Result<AttachmentPermit, String> {
        self.1
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            )
            .map_err(|_| "An inline attachment is already pending")?;
        Ok(AttachmentPermit(self.1.clone()))
    }
}
struct Slot {
    viewport: gtk::Layout,
    socket: gtk::Socket,
}
struct Ui {
    generation: u64,
    overlay: gtk::Overlay,
    webkit: webkit2gtk::WebView,
    slots: BTreeMap<u32, Slot>,
}
thread_local! { static UI:RefCell<Option<Ui>> = const { RefCell::new(None) }; }
fn clear(ui: &mut Ui) {
    for (_, slot) in std::mem::take(&mut ui.slots) {
        slot.viewport.hide();
        ui.overlay.remove(&slot.viewport);
    }
}
fn paint(runtime: &Runtime) {
    UI.with(|ui| {
        let ui = ui.borrow();
        let Some(ui) = ui.as_ref() else { return };
        let state = runtime.0.lock().ok();
        let live = state.as_ref().is_some_and(|s| {
            s.lifecycle.generation == ui.generation
                && s.lifecycle.phase == Phase::Running
                && s.lifecycle.heartbeat.elapsed() < Duration::from_millis(300)
                && ui.webkit.scale_factor() == 1
                && (ui.webkit.zoom_level() - 1.0).abs() < 0.001
        });
        let allocation = ui.webkit.allocation();
        for (id, slot) in &ui.slots {
            let rect = state
                .as_ref()
                .and_then(|s| s.frames.get(id))
                .copied()
                .flatten();
            let clip = if live {
                rect.and_then(|rect| {
                    inline_geometry::clip(rect, (allocation.width(), allocation.height()))
                })
            } else {
                None
            };
            if let Some(clip) = clip {
                slot.viewport.set_margin_start(clip.x);
                slot.viewport.set_margin_top(clip.y);
                slot.viewport.set_size_request(clip.width, clip.height);
                slot.viewport.set_size(clip.full_width, clip.full_height);
                slot.socket
                    .set_size_request(clip.full_width as i32, clip.full_height as i32);
                let (Some(horizontal), Some(vertical)) =
                    (slot.viewport.hadjustment(), slot.viewport.vadjustment())
                else {
                    slot.viewport.hide();
                    continue;
                };
                horizontal.set_value(f64::from(clip.offset_x));
                vertical.set_value(f64::from(clip.offset_y));
                slot.viewport.show();
            } else {
                slot.viewport.hide();
            }
        }
    });
}
fn prepare(webkit: webkit2gtk::WebView, runtime: &Runtime, generation: u64) -> Result<(), String> {
    UI.with(|ui| {
        if ui.borrow().is_none() {
            if webkit
                .display()
                .dynamic_cast::<gdkx11::X11Display>()
                .is_err()
            {
                return Err("Inline runtime requires X11".into());
            }
            let parent = webkit
                .parent()
                .and_then(|p| p.downcast::<gtk::Box>().ok())
                .ok_or("Unexpected editor parent")?;
            let position = parent
                .children()
                .iter()
                .position(|c| c == webkit.upcast_ref::<gtk::Widget>())
                .ok_or("Editor position unavailable")?;
            let (expand, fill, padding, pack) = parent.query_child_packing(&webkit);
            if pack != gtk::PackType::Start {
                return Err("Unexpected editor packing".into());
            }
            let overlay = gtk::Overlay::new();
            parent.remove(&webkit);
            overlay.add(&webkit);
            parent.pack_start(&overlay, expand, fill, padding);
            parent.reorder_child(&overlay, position as i32);
            overlay.show_all();
            *ui.borrow_mut() = Some(Ui {
                generation,
                overlay,
                webkit,
                slots: BTreeMap::new(),
            });
            let lease = runtime.clone();
            gtk::glib::timeout_add_local(Duration::from_millis(50), move || {
                paint(&lease);
                gtk::glib::ControlFlow::Continue
            });
        }
        let mut ui = ui.borrow_mut();
        let ui = ui.as_mut().unwrap();
        clear(ui);
        ui.generation = generation;
        Ok(())
    })
}
fn add_slot(generation: u64, id: u32, width: u32, height: u32) -> Result<u64, String> {
    UI.with(|ui| {
        let mut ui = ui.borrow_mut();
        let ui = ui.as_mut().ok_or("Inline UI unavailable")?;
        if ui.generation != generation || ui.slots.len() >= inline_protocol::MAX_VIEWS {
            return Err("Retired inline UI".into());
        }
        let viewport = gtk::Layout::new(None::<&gtk::Adjustment>, None::<&gtk::Adjustment>);
        viewport.set_halign(gtk::Align::Start);
        viewport.set_valign(gtk::Align::Start);
        viewport.set_no_show_all(true);
        viewport.set_size(width, height);
        let socket = gtk::Socket::new();
        socket.set_size_request(width as i32, height as i32);
        socket.connect_plug_removed(|_| true);
        viewport.put(&socket, 0, 0);
        ui.overlay.add_overlay(&viewport);
        viewport.realize();
        socket.realize();
        socket.show();
        viewport.hide();
        let xid = socket.id() as u64;
        ui.slots.insert(id, Slot { viewport, socket });
        Ok(xid)
    })
}
fn authorize(window: &WebviewWindow, host: &Host) -> Result<(), String> {
    preview_policy::authorize(window.label(), host.child)?;
    if !cfg!(feature = "custom-protocol") {
        return Err("Inline runtime requires embedded assets".into());
    }
    Ok(())
}
fn running(state: &State, generation: u64) -> Result<(), String> {
    if state.lifecycle.generation != generation || state.lifecycle.phase != Phase::Running {
        return Err("Inline runtime is retired or needs cleanup".into());
    }
    Ok(())
}
fn update(state: &State, changes: Vec<Change>) -> Result<(Update, Registry, Vec<u8>), String> {
    let update = Update {
        version: 1,
        generation: state.lifecycle.generation,
        sequence: state
            .wire_sequence
            .checked_add(1)
            .ok_or("Inline sequence exhausted")?,
        changes,
    };
    let mut registry = state.registry.clone();
    registry.accept(&update)?;
    let bytes = inline_protocol::encode(&update)?;
    Ok((update, registry, bytes))
}
fn delivered(state: &mut State, update: Update, registry: Registry) {
    state.wire_sequence = update.sequence;
    state.registry = registry;
}
fn uncertain(runtime: &Runtime, generation: u64) {
    if let Ok(mut state) = runtime.0.lock() {
        if state.lifecycle.generation == generation
            && matches!(state.lifecycle.phase, Phase::Starting | Phase::Running)
        {
            state.lifecycle.phase = Phase::Uncertain;
            state.frames.values_mut().for_each(|rect| *rect = None);
        }
    }
}
#[tauri::command]
pub async fn native_runtime_begin(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    runtime: tauri::State<'_, Runtime>,
    generation: u64,
) -> Result<(), String> {
    authorize(&window, &host)?;
    let runtime = runtime.inner().clone();
    {
        let mut s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
        s.lifecycle.begin(generation)?;
        s.registry = Registry::default();
        s.wire_sequence = 0;
        s.next_id = 0;
        s.frames.clear();
    }
    let supervisor = host.supervisor.clone();
    let app = window.app_handle().clone();
    let result = tauri::async_runtime::spawn_blocking({
        let runtime = runtime.clone();
        move || {
            let mut supervisor = supervisor.lock().map_err(|_| "Supervisor poisoned")?;
            if app
                .state::<crate::updates::Updates>()
                .installing
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                return Err("Update in progress".into());
            }
            {
                let s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
                if s.lifecycle.generation != generation || s.lifecycle.phase != Phase::Starting {
                    return Err("Inline start cancelled".into());
                }
            }
            let (send, receive) = std::sync::mpsc::channel();
            let ui_runtime = runtime.clone();
            window
                .with_webview(move |wv| {
                    let _ = send.send(prepare(wv.inner(), &ui_runtime, generation));
                })
                .map_err(|e| e.to_string())?;
            receive
                .recv_timeout(Duration::from_secs(3))
                .map_err(|_| "Inline UI timed out")??;
            let (initial, registry, bytes) = {
                let s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
                update(&s, vec![])?
            };
            let executable = std::env::current_exe()
                .map_err(|e| e.to_string())?
                .with_file_name("pn-local-inline-runtime");
            supervisor.start_stream(&executable, &bytes)?;
            supervisor.wait_control_applied(initial.sequence)?;
            let mut s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
            delivered(&mut s, initial, registry);
            s.lifecycle.finish_start(generation, true);
            Ok(())
        }
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    if result.is_err() {
        uncertain(&runtime, generation);
    }
    result
}
#[tauri::command]
pub async fn native_runtime_attach(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    runtime: tauri::State<'_, Runtime>,
    generation: u64,
    html: String,
    width: u32,
    height: u32,
) -> Result<u32, String> {
    authorize(&window, &host)?;
    if html.is_empty()
        || html.len() > inline_protocol::MAX_CONTENT_BYTES
        || width == 0
        || height == 0
        || width > 16384
        || height > 16384
    {
        return Err("Invalid inline content or dimensions".into());
    }
    let permit = runtime.reserve_attachment()?;
    let runtime = runtime.inner().clone();
    let supervisor = host.supervisor.clone();
    let result = tauri::async_runtime::spawn_blocking({
        let runtime = runtime.clone();
        move || {
            let _permit = permit;
            let mut supervisor = supervisor.lock().map_err(|_| "Supervisor poisoned")?;
            let id = {
                let mut s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
                running(&s, generation)?;
                if s.frames.len() >= inline_protocol::MAX_VIEWS {
                    return Err("Inline view budget exceeded".into());
                }
                s.next_id = s
                    .next_id
                    .checked_add(1)
                    .ok_or("Inline identity exhausted")?;
                s.next_id
            };
            let (send, receive) = std::sync::mpsc::channel();
            window
                .with_webview(move |_| {
                    let _ = send.send(add_slot(generation, id, width, height));
                })
                .map_err(|e| e.to_string())?;
            let xid = receive
                .recv_timeout(Duration::from_secs(3))
                .map_err(|_| "Inline slot timed out")??;
            let (update, registry, bytes) = {
                let s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
                running(&s, generation)?;
                update(
                    &s,
                    vec![Change::Attach {
                        id,
                        xid,
                        html,
                        width,
                        height,
                    }],
                )?
            };
            supervisor.send_control(&bytes)?;
            supervisor.wait_control_applied(update.sequence)?;
            let mut s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
            running(&s, generation)?;
            delivered(&mut s, update, registry);
            s.frames.insert(id, None);
            Ok(id)
        }
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    if result.is_err() {
        uncertain(&runtime, generation);
    }
    result
}
#[tauri::command]
pub async fn native_runtime_detach(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    runtime: tauri::State<'_, Runtime>,
    generation: u64,
    id: u32,
) -> Result<(), String> {
    authorize(&window, &host)?;
    let runtime = runtime.inner().clone();
    let supervisor = host.supervisor.clone();
    let result = tauri::async_runtime::spawn_blocking({
        let runtime = runtime.clone();
        move || {
            let mut supervisor = supervisor.lock().map_err(|_| "Supervisor poisoned")?;
            let packet = {
                let mut s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
                running(&s, generation)?;
                if !s.frames.contains_key(&id) {
                    return Ok(());
                }
                s.frames.insert(id, None);
                update(&s, vec![Change::Detach { id }])?
            };
            supervisor.send_control(&packet.2)?;
            supervisor.wait_control_applied(packet.0.sequence)?;
            {
                let mut s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
                running(&s, generation)?;
                delivered(&mut s, packet.0, packet.1);
                s.frames.remove(&id);
            }
            window
                .with_webview(move |_| {
                    UI.with(|ui| {
                        if let Some(ui) = ui.borrow_mut().as_mut() {
                            if ui.generation == generation {
                                if let Some(slot) = ui.slots.remove(&id) {
                                    slot.viewport.hide();
                                    ui.overlay.remove(&slot.viewport);
                                }
                            }
                        }
                    })
                })
                .map_err(|e| e.to_string())?;
            Ok(())
        }
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    if result.is_err() {
        uncertain(&runtime, generation);
    }
    result
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    id: u32,
    rect: Option<[f64; 10]>,
}
#[tauri::command]
pub fn native_runtime_layout(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    runtime: tauri::State<'_, Runtime>,
    generation: u64,
    sequence: u64,
    frames: Vec<Layout>,
) -> Result<(), String> {
    authorize(&window, &host)?;
    if frames.len() > inline_protocol::MAX_VIEWS {
        return Err("Inline layout budget exceeded".into());
    }
    let runtime = runtime.inner().clone();
    {
        let mut s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
        running(&s, generation)?;
        s.lifecycle.layout(generation, sequence, None)?;
        s.frames.values_mut().for_each(|rect| *rect = None);
        for frame in frames {
            if let Some(rect) = s.frames.get_mut(&frame.id) {
                *rect = frame.rect;
            }
        }
    }
    window
        .with_webview(move |_| paint(&runtime))
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn native_runtime_status(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    runtime: tauri::State<'_, Runtime>,
    generation: u64,
) -> Result<bool, String> {
    authorize(&window, &host)?;
    let runtime = runtime.inner().clone();
    let supervisor = host.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut supervisor = supervisor.lock().map_err(|_| "Supervisor poisoned")?;
        {
            let s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
            running(&s, generation)?;
        }
        let active = supervisor.connection_active()?;
        if !active {
            uncertain(&runtime, generation);
        }
        Ok(active)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn native_runtime_stop(
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    runtime: tauri::State<'_, Runtime>,
    generation: u64,
) -> Result<(), String> {
    authorize(&window, &host)?;
    let runtime = runtime.inner().clone();
    {
        let mut s = runtime.0.lock().map_err(|_| "Inline owner poisoned")?;
        if !s.lifecycle.stop(generation)? {
            return Ok(());
        }
    }
    let hide = runtime.clone();
    let _ = window.with_webview(move |_| paint(&hide));
    let supervisor = host.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = supervisor.lock().map_err(|_| "Supervisor poisoned")?.stop();
        runtime
            .0
            .lock()
            .map_err(|_| "Inline owner poisoned")?
            .lifecycle
            .finish_stop(generation, result.is_ok());
        if result.is_ok() {
            let _ = window.with_webview(move |_| {
                UI.with(|ui| {
                    if let Some(ui) = ui.borrow_mut().as_mut() {
                        if ui.generation == generation {
                            clear(ui);
                        }
                    }
                })
            });
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attachment_admission_rejects_concurrent_waiters_before_payload_capture() {
        let runtime = Runtime::default();
        let first = runtime.reserve_attachment().unwrap();
        assert!(runtime.reserve_attachment().is_err());
        let clone = runtime.clone();
        assert!(
            std::thread::spawn(move || clone.reserve_attachment().is_err())
                .join()
                .unwrap()
        );
        drop(first);
        assert!(runtime.reserve_attachment().is_ok());
    }
    #[test]
    fn uncertain_delivery_keeps_generation_until_confirmed_cleanup() {
        let runtime = Runtime::default();
        {
            let mut s = runtime.0.lock().unwrap();
            s.lifecycle.begin(7).unwrap();
            s.lifecycle.finish_start(7, true);
            s.frames.insert(1, Some([1.0; 10]));
        }
        uncertain(&runtime, 6);
        {
            let s = runtime.0.lock().unwrap();
            assert!(running(&s, 7).is_ok());
        }
        uncertain(&runtime, 7);
        {
            let mut s = runtime.0.lock().unwrap();
            assert!(running(&s, 7).is_err());
            assert!(s.frames[&1].is_none());
            assert!(s.lifecycle.begin(8).is_err());
            s.lifecycle.stop(7).unwrap();
            s.lifecycle.finish_stop(7, false);
            assert!(s.lifecycle.begin(8).is_err());
            s.lifecycle.stop(7).unwrap();
            s.lifecycle.finish_stop(7, true);
            s.lifecycle.begin(8).unwrap();
        }
        uncertain(&runtime, 7);
        assert_eq!(runtime.0.lock().unwrap().lifecycle.phase, Phase::Starting);
    }
}
