//! Storage for one exclusive copy lives outside the vault. Only the editor's
//! current OS-selected Vault can inspect its placement or retire its receipt.
use super::{Documents, VaultSession};
use native_documents::{
    copy_journal::{self, CopyJournal, JournalError},
    CopyAction, CopyOutcome,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Request {
    List {
        vault_id: String,
    },
    Inspect {
        vault_id: String,
        attempt_id: String,
    },
    Acknowledge {
        vault_id: String,
        attempt_id: String,
    },
    AckLive {
        vault_id: String,
        operation_id: u64,
    },
}

impl Request {
    pub(super) fn vault_id(&self) -> &str {
        match self {
            Self::List { vault_id }
            | Self::Inspect { vault_id, .. }
            | Self::Acknowledge { vault_id, .. }
            | Self::AckLive { vault_id, .. } => vault_id,
        }
    }
}

pub(super) fn current<T>(
    docs: &Documents,
    captured: &Arc<VaultSession>,
    work: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let active = docs.vault.lock().map_err(|_| "Vault session unavailable")?;
    if !active
        .as_ref()
        .is_some_and(|session| Arc::ptr_eq(session, captured))
    {
        return Err("The authorized vault was replaced".into());
    }
    work()
}

// A short-lived cooperating writer (including a fork before its CLOEXEC files
// close) can briefly retain this lock. Retry only opening a read-only journal;
// every attempt revalidates the private directory and acquires the same lock.
// Publication and acknowledgement remain single-dispatch operations.
fn open_readonly(root: &Path) -> Result<Option<CopyJournal>, JournalError> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(50);
    loop {
        let result = CopyJournal::open_readonly(root);
        let transient = matches!(&result, Err(JournalError::Io(error)) if matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted));
        if !transient || std::time::Instant::now() >= deadline {
            return result;
        }
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
}

pub(super) fn dispatch(
    root: &Path,
    session: &VaultSession,
    operation: u64,
    path: &str,
    source: &str,
    action: CopyAction,
) -> CopyOutcome {
    let id = &session.info.vault_id;
    let result = match action {
        CopyAction::Publish => CopyJournal::open(root)
            .and_then(|mut store| store.publish(&session.vault, id, operation, path, source)),
        CopyAction::Inspect => open_readonly(root).and_then(|store| match store {
            Some(store) => store.inspect_live(&session.vault, id, operation, path, source),
            None => {
                CopyJournal::inspect_without_journal(&session.vault, id, operation, path, source)
            }
        }),
    };
    result.unwrap_or(CopyOutcome::Uncertain)
}

pub(super) fn recover(
    root: &Path,
    session: &VaultSession,
    request: Request,
) -> Result<Value, String> {
    let vault = &session.vault;
    let vault_id = &session.info.vault_id;
    let mut store = match &request {
        Request::List { .. } | Request::Inspect { .. } => open_readonly(root),
        Request::AckLive { .. } | Request::Acknowledge { .. } => CopyJournal::open(root).map(Some),
    }
    .map_err(|_| "Copy records could not be opened safely.")?;
    let failed = "The retained copy could not be inspected or acknowledged.";
    Ok(match request {
        Request::List { .. } => {
            let entries = match store {
                Some(store) => store.pending(vault).map_err(|_| failed)?,
                None => Vec::new(),
            };
            json!({"vaultId":vault_id, "action":"list", "entries":entries})
        }
        Request::Inspect { attempt_id, .. } => {
            let entry = store
                .as_ref()
                .ok_or(failed)?
                .inspect(vault, &attempt_id)
                .map_err(|_| failed)?;
            json!({"vaultId":vault_id, "action":"inspect", "entry":entry})
        }
        Request::Acknowledge { attempt_id, .. } => {
            store
                .as_mut()
                .ok_or(failed)?
                .acknowledge(vault, &attempt_id)
                .map_err(|_| failed)?;
            json!({"vaultId":vault_id, "action":"acknowledge", "attemptId":attempt_id})
        }
        Request::AckLive { operation_id, .. } => {
            let id = copy_journal::attempt_id(vault_id, operation_id).map_err(|_| failed)?;
            if let Some(store) = store.as_mut() {
                store.acknowledge(vault, &id).map_err(|_| failed)?;
            }
            json!({"vaultId":vault_id, "action":"ack-live", "operationId":operation_id})
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn copy_recovery_accepts_only_scoped_closed_requests() {
        let id = "11".repeat(16);
        for request in [
            json!({"action":"list","vaultId":"scope"}),
            json!({"action":"inspect","vaultId":"scope","attemptId":id}),
            json!({"action":"ack-live","vaultId":"scope","operationId":2}),
        ] {
            assert_eq!(
                serde_json::from_value::<Request>(request.clone())
                    .unwrap()
                    .vault_id(),
                "scope"
            );
            let mut forged = request;
            forged
                .as_object_mut()
                .unwrap()
                .insert("path".into(), json!("/somewhere"));
            assert!(serde_json::from_value::<Request>(forged).is_err());
        }
        assert!(serde_json::from_value::<Request>(
            json!({"action":"acknowledge","vaultId":"scope"})
        )
        .is_err());
    }
}
