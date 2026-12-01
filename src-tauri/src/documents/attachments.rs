//! Attachment authority belongs to the current native editor and its vault.
use super::{
    copy_recovery, editor, operation, pick_folder_from_home, store, Dialog, Documents,
    SourceExportOutcome, VaultSession,
};
use crate::Host;
use native_documents::{prepare_attachments, Error, PreparedAttachment};
use serde::{Deserialize, Serialize};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{ipc::Response, AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const SELECTION_TTL: Duration = Duration::from_secs(180);
const UNAVAILABLE: &str = "The attachment selection is no longer available.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Note {
    vault_id: String,
    document_id: String,
}

pub(super) struct Selection {
    token: String,
    document_id: String,
    expires: Instant,
    files: Vec<PreparedAttachment>,
}

impl Selection {
    fn matches(&self, note: &Note, token: &str) -> bool {
        self.document_id == note.document_id && self.token == token && self.expires > Instant::now()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentSelection {
    token: String,
    files: Vec<AttachmentMetadata>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentMetadata {
    id: String,
    name: String,
    mime: &'static str,
    byte_length: usize,
}

fn current_note<T>(
    docs: &Documents,
    vault: &Arc<VaultSession>,
    note: &Note,
    work: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    copy_recovery::current(docs, vault, || {
        let store = store(docs)?;
        store
            .authorize_vault_note(&vault.vault, &note.document_id)
            .map_err(|_| "Open a note in the current vault to manage its attachments.")?;
        work()
    })
}

#[tauri::command]
pub async fn choose_attachments(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    note: Note,
) -> Result<Option<AttachmentSelection>, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    let vault = docs.capture_vault(&note.vault_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let _dialog = Dialog::acquire(&docs)?;
        current_note(&docs, &vault, &note, || {
            *vault.attachments.lock().map_err(|_| UNAVAILABLE)? = None;
            Ok(())
        })?;
        let Some(picked) = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Add image or PDF")
            .add_filter(
                "Images and PDF",
                &[
                    "png", "jpg", "jpeg", "webp", "pdf", "PNG", "JPG", "JPEG", "WEBP", "PDF",
                ],
            )
            .blocking_pick_files()
        else {
            return Ok(None);
        };
        let paths = picked
            .into_iter()
            .map(|path| {
                path.into_path()
                    .map_err(|_| "Choose local attachment files.")
            })
            .collect::<Result<Vec<_>, _>>()?;
        let files = prepare_attachments(&paths).map_err(|error| match error {
            Error::Rejected(reason) => reason,
            _ => "A selected attachment could not be read safely.",
        })?;
        let token = native_documents::new_vault_session_token()
            .map_err(|_| "Attachment authorization is unavailable.")?;
        current_note(&docs, &vault, &note, || {
            let metadata = files
                .iter()
                .map(|file| AttachmentMetadata {
                    id: file.attachment().id().into(),
                    name: file.name().into(),
                    mime: file.attachment().mime(),
                    byte_length: file.attachment().bytes().len(),
                })
                .collect();
            *vault.attachments.lock().map_err(|_| UNAVAILABLE)? = Some(Selection {
                token: token.clone(),
                document_id: note.document_id.clone(),
                expires: Instant::now() + SELECTION_TTL,
                files,
            });
            Ok(Some(AttachmentSelection {
                token,
                files: metadata,
            }))
        })
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum AttachmentBytes {
    Selection { token: String, index: usize },
    Stored { id: String },
}

#[tauri::command]
pub async fn attachment_bytes(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    note: Note,
    input: AttachmentBytes,
) -> Result<Response, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    let vault = docs.capture_vault(&note.vault_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        current_note(&docs, &vault, &note, || {
            let bytes = match input {
                AttachmentBytes::Selection { token, index } => vault
                    .attachments
                    .lock()
                    .map_err(|_| UNAVAILABLE)?
                    .as_ref()
                    .filter(|selection| selection.matches(&note, &token))
                    .and_then(|selection| selection.files.get(index))
                    .map(|file| file.attachment().bytes().to_vec())
                    .ok_or(UNAVAILABLE)?,
                AttachmentBytes::Stored { id } => vault
                    .vault
                    .read_attachment(&id)
                    .map_err(|_| "This attachment could not be read safely.")?
                    .map(|asset| asset.into_bytes())
                    .ok_or("This attachment is missing from the vault.")?,
            };
            Ok(Response::new(bytes))
        })
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExportAttachment {
    id: String,
    name: String,
}

#[tauri::command]
pub async fn export_attachment(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    note: Note,
    input: ExportAttachment,
) -> Result<SourceExportOutcome, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    let vault = docs.capture_vault(&note.vault_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let _dialog = Dialog::acquire(&docs)?;
        current_note(&docs, &vault, &note, || Ok(()))?;
        let Some(path) = pick_folder_from_home(&app, &window, "Choose attachment download folder")?
        else {
            return Ok(SourceExportOutcome::Cancelled);
        };
        let destination = native_documents::Vault::select_authorized(&path)
            .map_err(|_| "The destination folder could not be opened safely.")?;
        current_note(&docs, &vault, &note, || {
            let attachment = vault
                .vault
                .read_attachment(&input.id)
                .map_err(|_| "This attachment could not be verified.")?
                .ok_or("This attachment is missing from the vault.")?;
            Ok(
                match destination.export_attachment(&input.name, &attachment) {
                    Ok(()) => SourceExportOutcome::Exported,
                    Err(Error::Conflict) => SourceExportOutcome::Occupied,
                    Err(Error::PublicationUncertain(_)) => SourceExportOutcome::Uncertain,
                    Err(_) => SourceExportOutcome::Refused,
                },
            )
        })
    })
    .await
    .map_err(|_| "Attachment download could not be confirmed".to_string())?
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum AttachmentAction {
    Publish { token: String },
    Cancel { token: String },
}

#[tauri::command]
pub async fn finish_attachments(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    note: Note,
    input: AttachmentAction,
) -> Result<(), String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    let vault = docs.capture_vault(&note.vault_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        current_note(&docs, &vault, &note, || {
            let (token, publish) = match input {
                AttachmentAction::Publish { token } => (token, true),
                AttachmentAction::Cancel { token } => (token, false),
            };
            let selection = {
                let mut slot = vault.attachments.lock().map_err(|_| UNAVAILABLE)?;
                if !slot
                    .as_ref()
                    .is_some_and(|item| item.matches(&note, &token))
                {
                    return Err(UNAVAILABLE.into());
                }
                slot.take().ok_or(UNAVAILABLE)?
            };
            if publish {
                vault
                    .vault
                    .publish_attachments(&selection.files)
                    .map_err(|error| match error {
                        Error::Rejected(reason) => reason,
                        Error::PublicationUncertain(_) => {
                            "Attachment storage could not be verified. Select the originals again."
                        }
                        _ => "The attachments could not be stored safely.",
                    })?;
            }
            Ok(())
        })
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}
