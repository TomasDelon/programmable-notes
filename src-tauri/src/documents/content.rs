//! Bounded read-only snapshots, independent of editing grants and autosave.
use super::{copy_recovery, editor, operation, Documents, Host, VaultSession};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, WebviewWindow};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VaultContentInput {
    vault_id: String,
    paths: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultContentReply {
    vault_id: String,
    #[serde(flatten)]
    batch: native_documents::VaultSourceBatch,
}

fn read_current(
    docs: &Documents,
    captured: &Arc<VaultSession>,
    paths: &[String],
) -> Result<VaultContentReply, String> {
    copy_recovery::current(docs, captured, || Ok(()))?;
    // Never hold the document Store or current-vault mutex across file reads.
    let batch = captured
        .vault
        .read_sources(paths)
        .map_err(|_| "The source request could not be read safely.")?;
    copy_recovery::current(docs, captured, || {
        Ok(VaultContentReply {
            vault_id: captured.info.vault_id.clone(),
            batch,
        })
    })
}

#[tauri::command]
pub async fn read_vault_sources(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    input: VaultContentInput,
) -> Result<VaultContentReply, String> {
    let docs = editor(&app, &window, &host)?;
    let reservation = operation(&app, docs.clone())?;
    let captured = docs.capture_vault(&input.vault_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _reservation = reservation;
        read_current(&docs, &captured, &input.paths)
    })
    .await
    .map_err(|_| "The source read worker is unavailable.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn content_requires_the_current_vault_and_does_not_wait_for_editing_store() {
        let root = std::env::temp_dir().join(format!(
            "pn-content-command-{}",
            native_documents::new_vault_session_token().unwrap()
        ));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("note.md"), "\u{feff}# Exact\r\n").unwrap();
        let docs = Arc::new(Documents::default());
        let select = || native_documents::Vault::select_authorized(&root).unwrap();
        let info = docs
            .activate_vault(Some((select(), "display".into())))
            .unwrap()
            .unwrap();
        let captured = docs.capture_vault(&info.vault_id).unwrap();
        let store = docs.store.lock().unwrap();
        let worker_docs = docs.clone();
        let worker_scope = captured.clone();
        let (send, receive) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            send.send(read_current(
                &worker_docs,
                &worker_scope,
                &["note.md".into()],
            ))
            .unwrap();
        });
        let result = receive.recv_timeout(std::time::Duration::from_secs(2));
        drop(store);
        worker.join().unwrap();
        let reply = serde_json::to_value(result.unwrap().unwrap()).unwrap();
        assert_eq!(reply["entries"][0]["source"], "\u{feff}# Exact\r\n");
        assert_eq!(reply["vaultId"], info.vault_id);
        docs.activate_vault(Some((select(), "display".into())))
            .unwrap();
        assert!(read_current(&docs, &captured, &["note.md".into()]).is_err());
        assert!(docs.capture_vault(&info.vault_id).is_err());
    }
    #[test]
    fn vault_content_request_has_no_path_or_grant_authority() {
        let value = serde_json::json!({"vaultId":"scope","paths":["note.md"]});
        assert!(serde_json::from_value::<VaultContentInput>(value.clone()).is_ok());
        for key in ["root", "grantId", "source", "destinationPath"] {
            let mut forged = value.clone();
            forged[key] = serde_json::json!("forged");
            assert!(serde_json::from_value::<VaultContentInput>(forged).is_err());
        }
        assert!(
            serde_json::from_value::<VaultContentInput>(serde_json::json!({"paths":[]})).is_err()
        );
    }
}
