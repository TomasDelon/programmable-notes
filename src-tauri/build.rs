fn main() {
    #[cfg(feature = "local-inline-fixture")]
    {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap();
        for path in [
            "scripts/build-local-inline-fixture.mjs",
            "scripts/native-inline-react-v1",
            "package-lock.json",
            "package.json",
            ".nvmrc",
            "src-tauri/src/preview_activation.rs",
            "src-tauri/src/preview_browser_guards.rs",
        ] {
            println!("cargo:rerun-if-changed={}", root.join(path).display());
        }
        let status = std::process::Command::new("node")
            .arg(root.join("scripts/build-local-inline-fixture.mjs"))
            .arg(std::env::var_os("OUT_DIR").expect("Cargo output directory"))
            .current_dir(root)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("ESBUILD_BINARY_PATH")
            .status()
            .expect("Fixed fixture compiler");
        assert!(status.success(), "Fixed fixture compilation failed");
    }
    const COMMANDS: &[&str] = &[
        "start_preview",
        "stop_preview",
        "preview_connection_active",
        "host_probe",
        "open_documents",
        "open_notes_folder",
        "choose_vault",
        "vault_inventory",
        "desktop_context_read",
        "desktop_context_write",
        "desktop_recents",
        "import_vault_sources",
        #[cfg(target_os = "linux")]
        "choose_attachments",
        #[cfg(target_os = "linux")]
        "attachment_bytes",
        #[cfg(target_os = "linux")]
        "finish_attachments",
        #[cfg(target_os = "linux")]
        "export_attachment",
        "open_vault_sources",
        "create_vault_source",
        "create_vault_directory",
        "move_vault_file",
        "read_vault_sources",
        "desktop_update_check",
        "desktop_update_install",
        "save_document",
        "save_document_as",
        "export_note_source",
        "reopen_document",
        "observe_document",
        "watch_document",
        "poll_document_watch",
        "unwatch_document",
        "close_document",
        "confirm_discard",
        "set_documents_dirty",
        "enable_editor_close_guard",
        "editor_close_state",
        "resolve_editor_close",
        "recovery_draft",
        #[cfg(feature = "local-inline-fixture")]
        "native_inline_start",
        #[cfg(feature = "local-inline-fixture")]
        "native_inline_layout",
        #[cfg(feature = "local-inline-fixture")]
        "native_inline_stop",
        #[cfg(feature = "local-inline-runtime")]
        "native_runtime_begin",
        #[cfg(feature = "local-inline-runtime")]
        "native_runtime_attach",
        #[cfg(feature = "local-inline-runtime")]
        "native_runtime_detach",
        #[cfg(feature = "local-inline-runtime")]
        "native_runtime_layout",
        #[cfg(feature = "local-inline-runtime")]
        "native_runtime_status",
        #[cfg(feature = "local-inline-runtime")]
        "native_runtime_stop",
    ];
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("Tauri ACL/configuration build failed");
}
