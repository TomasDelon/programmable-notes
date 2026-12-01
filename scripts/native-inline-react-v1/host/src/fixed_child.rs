//! Shared fixed, admitted child. No standalone host or authored inputs.
use gtk::prelude::*;
use native_snapshot::{Event as NativeEvent, Snapshot, Termination};
use std::{cell::RefCell, io::Read, rc::Rc};
use webkit2gtk::{DownloadExt, LoadEvent, WebContextExt, WebProcessTerminationReason, WebViewExt};
use wry::{
    dpi::{LogicalPosition, LogicalSize},
    NewWindowResponse, PageLoadEvent, Rect, WebViewBuilder, WebViewBuilderExtUnix, WebViewExtUnix,
};

#[path = "native_snapshot.rs"]
mod native_snapshot;
#[path = "../../../../src-tauri/src/preview_activation.rs"]
mod preview_activation;
#[path = "../../../../src-tauri/src/preview_browser_guards.rs"]
mod preview_browser_guards;

const FIXTURE: &str = include_str!(concat!(env!("OUT_DIR"), "/fixture.html"));
pub static BUILD_EVIDENCE: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/fixture-evidence.bin"));
const REJECTED_TITLE: &[u8] =
    br#"{"fixture":"inline-react-guarded-v2","ready":false,"error":"receipt-overflow"}"#;

pub fn child() -> Result<(), Box<dyn std::error::Error>> {
    let mut payload = String::new();
    std::io::stdin().take(65).read_to_string(&mut payload)?;
    if payload.is_empty()
        || payload.len() > 64
        || !payload.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err("Invalid trusted parent XID".into());
    }
    let parent: u64 = payload.parse()?;
    if parent == 0 {
        return Err("Invalid trusted parent XID".into());
    }
    gtk::init()?;
    let plug = gtk::Plug::new(parent as _);
    plug.set_default_size(300, 120);
    plug.realize();
    let receipt_window = plug.window().ok_or("Own Plug native window missing")?;
    let receipt_atom = gtk::gdk::Atom::intern("_PN_FIXTURE_STATE");
    let bridge_atom = gtk::gdk::Atom::intern("_PN_FIXTURE_BRIDGE");
    let utf8_atom = gtk::gdk::Atom::intern("UTF8_STRING");
    // This independent sentinel persists even if React updates STATE before observation.
    gtk::gdk::property_change(
        &receipt_window,
        &bridge_atom,
        &utf8_atom,
        8,
        gtk::gdk::PropMode::Replace,
        gtk::gdk::ChangeData::UChars(br#"{"bridge":"native-before-webkit"}"#),
    );
    gtk::gdk::property_change(
        &receipt_window,
        &receipt_atom,
        &utf8_atom,
        8,
        gtk::gdk::PropMode::Replace,
        gtk::gdk::ChangeData::UChars(br#"{"bridge":"native-before-webkit"}"#),
    );
    receipt_window.display().flush();
    let native_window = receipt_window.clone();
    let native_atom = gtk::gdk::Atom::intern("_PN_FIXTURE_NATIVE");
    let native_utf8 = gtk::gdk::Atom::intern("UTF8_STRING");
    let native_state = RefCell::new(Snapshot::default());
    let native_update = Rc::new(move |event: Option<NativeEvent>| {
        let json = {
            let mut state = native_state.borrow_mut();
            if let Some(event) = event {
                state.record(event);
            }
            state.json()
        };
        gtk::gdk::property_change(
            &native_window,
            &native_atom,
            &native_utf8,
            8,
            gtk::gdk::PropMode::Replace,
            gtk::gdk::ChangeData::UChars(json.as_bytes()),
        );
        native_window.display().flush();
    });
    native_update(None);
    let native_navigation = native_update.clone();
    let native_page = native_update.clone();
    let _view = WebViewBuilder::new()
        .with_focused(false)
        .with_incognito(true)
        .with_devtools(false)
        .with_bounds(Rect {
            position: LogicalPosition::new(0, 0).into(),
            size: LogicalSize::new(300, 120).into(),
        })
        .with_navigation_handler(move |url| {
            // Retained v1 rule: authored same-URL about:blank navigation is not
            // denied by this allowlist. Tightening awaits native policy-event proof.
            let allowed = matches!(url.as_str(), "about:blank");
            if !allowed {
                native_navigation(Some(NativeEvent::NavigationDenied));
            }
            allowed
        })
        .with_download_started_handler(|_, _| false)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        // The pinned GTK backend installs this before initial navigation. Its
        // Started event maps to WebKit Committed, not provisional load start.
        .with_on_page_load_handler(move |event, _url| match event {
            PageLoadEvent::Started => native_page(Some(NativeEvent::Committed)),
            PageLoadEvent::Finished => native_page(Some(NativeEvent::Finished)),
        })
        .with_document_title_changed_handler(move |title| {
            // An empty initial title must not erase the independent native sentinel.
            if title.is_empty() {
                return;
            }
            let diagnostic = if title.len() <= 256 {
                title.as_bytes()
            } else {
                REJECTED_TITLE
            };
            // Untrusted diagnostic data is written only to this child's own window.
            // It never selects a command, source mutation, file or supervisor action.
            gtk::gdk::property_change(
                &receipt_window,
                &receipt_atom,
                &utf8_atom,
                8,
                gtk::gdk::PropMode::Replace,
                gtk::gdk::ChangeData::UChars(diagnostic),
            );
            receipt_window.display().flush();
        })
        .build_gtk(&plug)?;
    // No URL/HTML was supplied: construction cannot publish authored JavaScript.
    // The native-owned admission is consumed even if guard setup or load fails.
    let webkit = _view.webview();
    native_update(Some(NativeEvent::Built));
    let activation = preview_activation::Activation::default();
    activation.run(
        true,
        || {
            preview_browser_guards::install(&webkit)?;
            // Cancel at download creation, before Wry's destination-selection path.
            let context = webkit.context().ok_or("Preview context unavailable")?;
            context.connect_download_started(|_, download| download.cancel());
            let native_failure = native_update.clone();
            webkit.connect_load_failed(move |_, _, _, _| {
                native_failure(Some(NativeEvent::LoadFailed));
                false
            });
            let native_termination = native_update.clone();
            webkit.connect_web_process_terminated(move |_, reason| {
                let reason = match reason {
                    WebProcessTerminationReason::Crashed => Termination::Crashed,
                    WebProcessTerminationReason::ExceededMemoryLimit => Termination::MemoryLimit,
                    WebProcessTerminationReason::TerminatedByApi => Termination::ApiTerminated,
                    _ => Termination::Unknown,
                };
                native_termination(Some(NativeEvent::Terminated(reason)));
            });
            let native_provisional = native_update.clone();
            webkit.connect_load_changed(move |_, event| {
                if event == LoadEvent::Started {
                    native_provisional(Some(NativeEvent::ProvisionalStarted));
                }
            });
            native_update(Some(NativeEvent::GuardsInstalled));
            Ok::<_, Box<dyn std::error::Error>>(())
        },
        || {
            native_update(Some(NativeEvent::PublicationRequested));
            _view.load_html(FIXTURE)?;
            native_update(Some(NativeEvent::PublicationReturned));
            Ok(())
        },
    )?;
    plug.show_all();
    println!(
        "CHILD_READY pid={} trusted_parent={parent}",
        std::process::id()
    );
    gtk::main();
    Ok(())
}
