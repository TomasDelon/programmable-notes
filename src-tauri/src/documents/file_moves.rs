//! Editor-only relocation of already authorized vault files. No absolute paths
//! or document-created authority enter this command.
use super::{copy_recovery, editor, operation, store, Host, VaultSession};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, WebviewWindow};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Live {
    vault_id: String,
    operation_id: String,
    grant_id: String,
    revision: String,
    source_path: String,
    destination_path: String,
}
#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Move(Live),
    Inspect(Live),
    Acknowledge(Live),
    RetainAndClose(Live),
    List {
        vault_id: String,
    },
    InspectPending {
        vault_id: String,
        operation_id: String,
    },
    AcknowledgePending {
        vault_id: String,
        operation_id: String,
        observation_id: String,
    },
}
impl Request {
    fn vault_id(&self) -> &str {
        match self {
            Self::Move(v) | Self::Inspect(v) | Self::Acknowledge(v) | Self::RetainAndClose(v) => {
                &v.vault_id
            }
            Self::List { vault_id }
            | Self::InspectPending { vault_id, .. }
            | Self::AcknowledgePending { vault_id, .. } => vault_id,
        }
    }
}
fn recovery(session: &VaultSession, request: Request) -> Result<Value, String> {
    let vault = &session.vault;
    let vault_id = &session.info.vault_id;
    let failed = "File move recovery could not be inspected or acknowledged safely.";
    Ok(match request {
        Request::List { .. } => json!({"action":"list", "vaultId":vault_id,
            "entries": native_documents::pending_vault_file_moves(vault).map_err(|_| failed)?}),
        Request::InspectPending { operation_id, .. } => {
            json!({"action":"inspect-pending", "vaultId":vault_id,
            "entry": native_documents::inspect_pending_vault_file_move(vault, &operation_id).map_err(|_| failed)?})
        }
        Request::AcknowledgePending {
            operation_id,
            observation_id,
            ..
        } => {
            native_documents::acknowledge_pending_vault_file_move(
                vault,
                &operation_id,
                &observation_id,
            )
            .map_err(|_| failed)?;
            json!({"action":"acknowledge-pending", "vaultId":vault_id, "operationId":operation_id, "observationId":observation_id})
        }
        _ => return Err(failed.into()),
    })
}

#[tauri::command]
pub async fn move_vault_file(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    input: Request,
) -> Result<Value, String> {
    let docs = editor(&app, &window, &host)?;
    let reservation = operation(&app, docs.clone())?;
    let captured = docs.capture_vault(input.vault_id())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _reservation = reservation;
        copy_recovery::current(&docs, &captured, || {
            let (action, live) = match input {
                Request::Move(v) => ("move", v),
                Request::Inspect(v) => ("inspect", v),
                Request::Acknowledge(v) => ("acknowledge", v),
                Request::RetainAndClose(v) => ("retain-and-close", v),
                request => return recovery(&captured, request),
            };
            let mut store = store(&docs)?;
            let vault = &captured.vault;
            let Live {
                operation_id,
                vault_id,
                grant_id,
                revision,
                source_path,
                destination_path,
            } = live;
            let mut outcome = match action {
                "move" => serde_json::to_value(store.move_vault_file(
                    vault,
                    &grant_id,
                    &revision,
                    &source_path,
                    &destination_path,
                    &operation_id,
                )),
                "inspect" => serde_json::to_value(store.inspect_vault_file_move(
                    vault,
                    &grant_id,
                    &revision,
                    &source_path,
                    &destination_path,
                    &operation_id,
                )),
                "acknowledge" => {
                    store
                        .acknowledge_vault_file_move(
                            vault,
                            &grant_id,
                            &revision,
                            &source_path,
                            &destination_path,
                            &operation_id,
                        )
                        .map_err(|_| "File move acknowledgement is unconfirmed.")?;
                    Ok(json!({"status":"acknowledged"}))
                }
                _ => {
                    store
                        .release_file_move_for_recovery(
                            vault,
                            &grant_id,
                            &revision,
                            &source_path,
                            &destination_path,
                            &operation_id,
                        )
                        .map_err(|_| "File move recovery closure is unconfirmed.")?;
                    Ok(json!({"status":"released"}))
                }
            }
            .map_err(|_| "File move response is unavailable.")?;
            let fields = outcome
                .as_object_mut()
                .ok_or("File move response is unavailable.")?;
            for (key, value) in [
                ("vaultId", vault_id),
                ("operationId", operation_id),
                ("grantId", grant_id),
                ("sourcePath", source_path),
                ("destinationPath", destination_path),
            ] {
                fields.insert(key.into(), json!(value));
            }
            Ok(outcome)
        })
    })
    .await
    .map_err(|_| "File move worker is unavailable.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn file_moves_accept_only_closed_scoped_requests() {
        for action in ["move", "inspect", "acknowledge", "retain-and-close"] {
            let mut value = json!({"action":action,"vaultId":"vault","operationId":"op","grantId":"grant","revision":"old","sourcePath":"A.md","destinationPath":"B.md"});
            assert_eq!(
                serde_json::from_value::<Request>(value.clone())
                    .unwrap()
                    .vault_id(),
                "vault"
            );
            value["absolutePath"] = json!("/outside");
            assert!(serde_json::from_value::<Request>(value).is_err());
        }
        assert!(
            serde_json::from_value::<Request>(json!({"action":"move","vaultId":"vault"})).is_err()
        );
        assert!(serde_json::from_value::<Request>(
            json!({"action":"list","vaultId":"vault","grantId":"forged"})
        )
        .is_err());
    }
}
