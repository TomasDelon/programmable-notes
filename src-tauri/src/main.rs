#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod documents;
mod downloads;
mod editor_close;
#[cfg(all(target_os = "linux", feature = "local-inline-fixture"))]
mod inline_fixture_geometry;
#[cfg(all(
    target_os = "linux",
    any(feature = "local-inline-fixture", feature = "local-inline-runtime")
))]
mod inline_fixture_session;
#[cfg(all(target_os = "linux", feature = "local-inline-fixture"))]
mod local_inline;
#[cfg(all(feature = "local-inline-fixture", feature = "local-inline-runtime"))]
compile_error!("Select one optional inline build, never both owners");
#[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
mod inline_geometry;
#[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
mod inline_protocol;
#[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
mod native_inline_runtime;
#[cfg(target_os = "linux")]
mod preview_activation;
#[cfg(target_os = "linux")]
mod preview_failure;
#[cfg(target_os = "linux")]
mod preview_permissions;
#[cfg(target_os = "linux")]
mod renderer_failure;
mod updates;
#[cfg(target_os = "linux")]
use documents::attachments::{
    attachment_bytes, choose_attachments, export_attachment, finish_attachments,
};
#[cfg(target_os = "linux")]
use documents::content::read_vault_sources;
#[cfg(target_os = "linux")]
use documents::file_moves::move_vault_file;
use documents::{
    choose_vault, close_document, confirm_discard, create_vault_directory, create_vault_source,
    desktop_context_read, desktop_context_write, desktop_recents, editor_close_state,
    enable_editor_close_guard, export_note_source, import_vault_sources, observe_document,
    open_documents, open_notes_folder, open_vault_sources, poll_document_watch, recovery_draft,
    reopen_document, resolve_editor_close, save_document, save_document_as, set_documents_dirty,
    unwatch_document, vault_inventory, watch_document,
};
use preview_policy::{authorize, Supervisor, MAX_HTML_BYTES};
use std::{
    io::{self, Read},
    sync::Mutex,
};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

struct Host {
    child: bool,
    supervisor: std::sync::Arc<Mutex<Supervisor>>,
}
#[tauri::command]
fn host_probe(
    window: WebviewWindow,
    state: tauri::State<'_, Host>,
) -> Result<&'static str, String> {
    authorize(window.label(), state.child)?;
    Ok("editor-host-only") // A positive control for actual registered-command ACL denial tests.
}
#[tauri::command]
async fn start_preview(
    window: WebviewWindow,
    state: tauri::State<'_, Host>,
    html: String,
) -> Result<String, String> {
    authorize(window.label(), state.child)?;
    if cfg!(feature = "local-inline-runtime") {
        return Err("The document runtime exclusively owns the native service".into());
    }
    if !cfg!(feature = "custom-protocol") {
        return Err("Native preview requires an embedded-asset build; tauri dev cannot cross the private network boundary".into());
    }
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let supervisor = state.supervisor.clone();
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut supervisor = supervisor
            .lock()
            .map_err(|_| "Supervisor poisoned".to_string())?;
        if app
            .try_state::<updates::Updates>()
            .is_some_and(|updates| updates.installing.load(std::sync::atomic::Ordering::SeqCst))
        {
            return Err("Preview cannot start while an update is installing".into());
        }
        supervisor.start(&executable, &html)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn stop_preview(window: WebviewWindow, state: tauri::State<'_, Host>) -> Result<(), String> {
    authorize(window.label(), state.child)?;
    if cfg!(feature = "local-inline-runtime") {
        return Err("The document runtime exclusively owns the native service".into());
    }
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || {
        supervisor
            .lock()
            .map_err(|_| "Supervisor poisoned".to_string())?
            .stop()
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn preview_connection_active(
    window: WebviewWindow,
    state: tauri::State<'_, Host>,
) -> Result<bool, String> {
    authorize(window.label(), state.child)?;
    if cfg!(feature = "local-inline-runtime") {
        return Err("The document runtime exclusively owns the native service".into());
    }
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || {
        supervisor
            .lock()
            .map_err(|_| "Supervisor poisoned".to_string())?
            .connection_active()
    })
    .await
    .map_err(|e| e.to_string())?
}
fn allowed_navigation(url: &tauri::Url) -> bool {
    let local = matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("tauri", Some("localhost"), None) | ("http" | "https", Some("tauri.localhost"), None)
    ) || (!cfg!(feature = "custom-protocol")
        && url.as_str().starts_with("http://127.0.0.1:5173/"));
    matches!(url.as_str(), "about:srcdoc" | "about:blank")
        || (local
            && matches!(
                url.path(),
                "" | "/" | "/index.html" | "/native-preview.html"
            ))
}

fn main() {
    let child = std::env::args().any(|arg| arg == "--preview-child");
    // The test-only preview shell lets WebDriver invoke registered commands directly.
    // It cannot grant capabilities or bypass the production authorization function.
    let probe =
        cfg!(feature = "security-test") && std::env::args().any(|arg| arg == "--security-probe");
    let editor_probe =
        cfg!(feature = "security-test") && std::env::args().any(|arg| arg == "--security-editor");
    let child = child || probe;
    let html = if child && !probe {
        let mut text = String::new();
        io::stdin()
            .take((MAX_HTML_BYTES + 1) as u64)
            .read_to_string(&mut text)
            .expect("Invalid preview input");
        assert!(text.len() <= MAX_HTML_BYTES, "Preview input too large");
        Some(text)
    } else {
        None
    };
    let mut context = tauri::generate_context!();
    if child {
        // This unprivileged shell uses its own static navigation/network CSP plus
        // the inner artifact's hash CSP. Inheriting the editor's script-src would
        // forbid every dynamically compiled document hash in srcdoc.
        context.config_mut().app.security.csp = None;
        context.config_mut().app.security.dev_csp = None;
    }

    let mut builder = tauri::Builder::default()
        .manage(Host {
            child,
            supervisor: std::sync::Arc::new(Mutex::new(Supervisor::default())),
        })
        .manage(updates::Updates::default())
        .invoke_handler(tauri::generate_handler![
            start_preview,
            stop_preview,
            preview_connection_active,
            host_probe,
            open_documents,
            open_notes_folder,
            choose_vault,
            vault_inventory,
            desktop_context_read,
            desktop_context_write,
            desktop_recents,
            import_vault_sources,
            #[cfg(target_os = "linux")]
            choose_attachments,
            #[cfg(target_os = "linux")]
            attachment_bytes,
            #[cfg(target_os = "linux")]
            finish_attachments,
            #[cfg(target_os = "linux")]
            export_attachment,
            open_vault_sources,
            create_vault_source,
            create_vault_directory,
            move_vault_file,
            read_vault_sources,
            save_document,
            save_document_as,
            export_note_source,
            reopen_document,
            observe_document,
            watch_document,
            poll_document_watch,
            unwatch_document,
            close_document,
            confirm_discard,
            set_documents_dirty,
            enable_editor_close_guard,
            editor_close_state,
            resolve_editor_close,
            recovery_draft,
            updates::desktop_update_check,
            updates::desktop_update_install,
            #[cfg(all(target_os = "linux", feature = "local-inline-fixture"))]
            local_inline::native_inline_start,
            #[cfg(all(target_os = "linux", feature = "local-inline-fixture"))]
            local_inline::native_inline_layout,
            #[cfg(all(target_os = "linux", feature = "local-inline-fixture"))]
            local_inline::native_inline_stop,
            #[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
            native_inline_runtime::native_runtime_begin,
            #[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
            native_inline_runtime::native_runtime_attach,
            #[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
            native_inline_runtime::native_runtime_detach,
            #[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
            native_inline_runtime::native_runtime_layout,
            #[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
            native_inline_runtime::native_runtime_status,
            #[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
            native_inline_runtime::native_runtime_stop
        ]);
    #[cfg(all(target_os = "linux", feature = "local-inline-fixture"))]
    {
        builder = builder.manage(local_inline::Fixture::default());
    }
    #[cfg(all(target_os = "linux", feature = "local-inline-runtime"))]
    {
        builder = builder.manage(native_inline_runtime::Runtime::default());
    }

    if !child {
        builder = builder
            .plugin(tauri_plugin_dialog::init())
            .plugin(updates::plugin())
            .manage(std::sync::Arc::new(documents::Documents::default()))
            .on_window_event(documents::close_requested);
    }
    let app = builder
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            if !child {
                native_documents::configure_file_moves(&app.path().app_data_dir()?)?;
            }
            let label = if child { "preview" } else { "editor" };
            let url = WebviewUrl::App(
                if child || editor_probe {
                    "native-preview.html"
                } else {
                    "index.html"
                }
                .into(),
            );
            let mut builder = WebviewWindowBuilder::new(app, label, url)
                .title(if child {
                    "Unprivileged document preview"
                } else {
                    "Programmable Notes"
                })
                .disable_drag_drop_handler()
                // Rebuilding untrusted output must not take source typing focus.
                // The user can still explicitly activate and interact with it.
                .focused(!child)
                .incognito(child)
                .on_navigation(allowed_navigation);
            if child {
                // Native download handling is independent of IPC and iframe permissions.
                builder = builder.on_download(downloads::deny);
            }
            #[cfg(target_os = "linux")]
            let renderer_hook = std::sync::Arc::new(std::sync::Once::new());
            #[cfg(target_os = "linux")]
            if child {
                let html = html.clone();
                let activation = std::sync::Arc::new(preview_activation::Activation::default());
                let renderer_hook = renderer_hook.clone();
                // The shell stays empty until this native callback installs all
                // guards. Neither DOMContentLoaded nor a renderer message admits author code.
                builder = builder.on_page_load(move |window, payload| {
                    if child
                        && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
                        && preview_activation::trusted_shell(
                            payload.url().as_str(),
                            cfg!(feature = "custom-protocol"),
                        )
                    {
                        if preview_permissions::activate(
                            &window,
                            child,
                            activation.clone(),
                            renderer_hook.clone(),
                            html.clone(),
                        )
                        .is_err()
                        {
                            eprintln!("NATIVE_PREVIEW_ACTIVATION_FAILED reason=dispatch");
                            window.app_handle().exit(1);
                        }
                    }
                });
            }
            let _window = builder.build()?;
            #[cfg(target_os = "linux")]
            if child {
                // Observe startup loss as before. The activation callback repeats
                // this installation through the same native Once before author code.
                preview_failure::install_once(&_window, renderer_hook)?;
            } else {
                renderer_failure::install(&_window)?;
            }
            Ok(())
        })
        .build(context)
        .expect("Failed to start native runtime");
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Ok(mut supervisor) = app.state::<Host>().supervisor.lock() {
                let _ = supervisor.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_root_navigation_and_boundary() {
        for url in [
            "tauri://localhost",
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "tauri://localhost/native-preview.html",
            "http://tauri.localhost/",
            "about:srcdoc",
            "about:blank",
        ] {
            assert!(
                allowed_navigation(&tauri::Url::parse(url).unwrap()),
                "Rejected embedded root: {url}"
            );
        }
        for url in [
            "https://example.com/",
            "tauri://evil/index.html",
            "tauri://localhost:1234/",
            "http://tauri.localhost.evil/",
            "http://127.0.0.1:9999/",
            "tauri://localhost/assets/author.js",
            "file:///etc/passwd",
            "javascript:alert(1)",
        ] {
            assert!(
                !allowed_navigation(&tauri::Url::parse(url).unwrap()),
                "Allowed external/unlisted navigation: {url}"
            );
        }
    }
}
