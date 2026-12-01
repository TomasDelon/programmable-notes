//! Only this editor-side module turns native picker selections into file grants.
#[cfg(target_os = "linux")]
pub mod attachments;
#[cfg(target_os = "linux")]
pub mod content;
#[cfg(target_os = "linux")]
mod copy_recovery;
#[cfg(target_os = "linux")]
pub mod file_moves;
use crate::{
    editor_close::{
        Action as GuardAction, Busy as GuardBusy, Decision as GuardDecision, Gate as CloseGate,
        Phase as GuardPhase,
    },
    Host,
};
use native_documents::{Document, Saved, Store};
use preview_policy::authorize;
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
#[derive(Default)]
pub struct Documents {
    store: Mutex<Store>,
    close_gate: Mutex<CloseGate>,
    #[cfg(target_os = "linux")]
    vault: Mutex<Option<Arc<VaultSession>>>,
    pub dirty: AtomicBool,
    pub client_busy: AtomicBool,
    renderer_stopped: AtomicBool,
    pub operations: AtomicUsize,
    dialog: AtomicBool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    vault_id: String,
    display_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    restore_path: Option<String>,
}
#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum VaultInventoryInput {
    Start {
        vault_id: String,
    },
    Continue {
        vault_id: String,
        sweep_id: String,
        cursor: String,
    },
    Retire {
        vault_id: String,
        sweep_id: String,
    },
}
impl VaultInventoryInput {
    fn vault_id(&self) -> &str {
        match self {
            Self::Start { vault_id }
            | Self::Continue { vault_id, .. }
            | Self::Retire { vault_id, .. } => vault_id,
        }
    }
    fn is_retire(&self) -> bool {
        matches!(self, Self::Retire { .. })
    }
}
#[derive(Debug, Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum VaultInventoryReply {
    Page {
        vault_id: String,
        sweep_id: String,
        sequence: usize,
        entries: Vec<native_documents::InventoryEntry>,
        next_cursor: Option<String>,
    },
    Unstable {
        vault_id: String,
        sweep_id: String,
    },
    Retired {
        vault_id: String,
        sweep_id: String,
    },
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AcquisitionRefusalCode {
    Rejected,
    Io,
    Conflict,
}
#[derive(Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum VaultDocuments {
    Acquired {
        vault_id: String,
        documents: Vec<Document>,
    },
    Refused {
        vault_id: String,
        paths: Vec<String>,
        code: AcquisitionRefusalCode,
    },
}
#[derive(Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum VaultCreated {
    Acquired {
        vault_id: String,
        document: Document,
    },
    Refused {
        vault_id: String,
        path: String,
        code: AcquisitionRefusalCode,
    },
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConflictCopyInput {
    action: native_documents::CopyAction,
    operation_id: u64,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum CreateSourceReply {
    Document(VaultCreated),
    Copy {
        #[serde(rename = "vaultId")]
        vault_id: String,
        path: String,
        #[serde(rename = "operationId")]
        operation_id: u64,
        #[serde(flatten)]
        outcome: native_documents::CopyOutcome,
    },
}
#[cfg(target_os = "linux")]
fn acquisition_refusal(error: native_documents::Error) -> Result<AcquisitionRefusalCode, String> {
    match error {
        native_documents::Error::Rejected(_) => Ok(AcquisitionRefusalCode::Rejected),
        native_documents::Error::Io(_) => Ok(AcquisitionRefusalCode::Io),
        native_documents::Error::Conflict => Ok(AcquisitionRefusalCode::Conflict),
        error => Err(error.to_string()),
    }
}
#[cfg(target_os = "linux")]
fn vault_documents_outcome(
    vault_id: String,
    paths: Vec<String>,
    result: Result<Vec<Document>, native_documents::Error>,
) -> Result<VaultDocuments, String> {
    match result {
        Ok(documents) => Ok(VaultDocuments::Acquired {
            vault_id,
            documents,
        }),
        Err(error) => Ok(VaultDocuments::Refused {
            vault_id,
            paths,
            code: acquisition_refusal(error)?,
        }),
    }
}
#[cfg(target_os = "linux")]
fn vault_created_outcome(
    vault_id: String,
    path: String,
    result: Result<Document, native_documents::Error>,
) -> Result<VaultCreated, String> {
    match result {
        Ok(document) => Ok(VaultCreated::Acquired { vault_id, document }),
        Err(error) => Ok(VaultCreated::Refused {
            vault_id,
            path,
            code: acquisition_refusal(error)?,
        }),
    }
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VaultDirectoryInput {
    vault_id: String,
    operation_id: String,
    path: String,
}
#[derive(Debug, Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum VaultDirectoryReply {
    Created {
        vault_id: String,
        operation_id: String,
        directory: native_documents::CreatedDirectory,
    },
    Refused {
        vault_id: String,
        operation_id: String,
        path: String,
        code: AcquisitionRefusalCode,
    },
    Uncertain {
        vault_id: String,
        operation_id: String,
        path: String,
    },
}
#[cfg(target_os = "linux")]
fn capture_directory_scope(
    docs: &Documents,
    input: &VaultDirectoryInput,
) -> Result<Arc<VaultSession>, String> {
    // Correlation only: this ID never authorizes a vault or makes retries idempotent.
    if input.operation_id.len() != 32
        || !input
            .operation_id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err("Invalid directory operation identifier".into());
    }
    docs.capture_vault(&input.vault_id)
}
#[cfg(target_os = "linux")]
fn vault_directory_outcome(
    input: VaultDirectoryInput,
    result: Result<native_documents::CreatedDirectory, native_documents::Error>,
) -> Result<VaultDirectoryReply, String> {
    let VaultDirectoryInput {
        vault_id,
        operation_id,
        path,
    } = input;
    match result {
        Ok(directory) => Ok(VaultDirectoryReply::Created {
            vault_id,
            operation_id,
            directory,
        }),
        Err(native_documents::Error::PublicationUncertain(_)) => {
            Ok(VaultDirectoryReply::Uncertain {
                vault_id,
                operation_id,
                path,
            })
        }
        Err(error) => Ok(VaultDirectoryReply::Refused {
            vault_id,
            operation_id,
            path,
            code: acquisition_refusal(error)?,
        }),
    }
}
#[cfg(target_os = "linux")]
struct VaultSession {
    info: VaultInfo,
    vault: native_documents::Vault,
    inventory: Mutex<InventorySlot>,
    attachments: Mutex<Option<attachments::Selection>>,
    replaced: AtomicBool,
}
#[cfg(target_os = "linux")]
const INVENTORY_IDLE_TTL: std::time::Duration = std::time::Duration::from_secs(30);
#[cfg(target_os = "linux")]
struct ActiveInventory {
    id: String,
    cursor: String,
    sequence: usize,
    deadline: std::time::Instant,
    sweep: native_documents::InventorySweep,
}
#[cfg(target_os = "linux")]
#[derive(Default)]
struct InventorySlot {
    active: Option<ActiveInventory>,
    known_retired: Option<String>,
    // Retain the actual Source object: destroy is idempotent and never targets a recycled ID.
    timer: Option<(String, webkit2gtk::glib::Source)>,
}
#[cfg(target_os = "linux")]
impl InventorySlot {
    fn finish(&mut self) {
        if let Some(active) = self.active.take() {
            self.known_retired = Some(active.id);
        }
        if let Some((_, source)) = self.timer.take() {
            source.destroy();
        }
    }
    fn finish_id(&mut self, id: String) {
        self.known_retired = Some(id);
        self.finish();
    }
}
#[cfg(target_os = "linux")]
impl Drop for InventorySlot {
    fn drop(&mut self) {
        self.finish();
    }
}
#[cfg(target_os = "linux")]
fn inventory_token(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
#[cfg(target_os = "linux")]
impl VaultSession {
    fn expire_inventory(&self, sweep_id: &str, now: std::time::Instant) -> bool {
        let Ok(mut slot) = self.inventory.try_lock() else {
            return false;
        };
        // The same sweep can have a newly renewed deadline. Never act on an old
        // callback's expectation; inspect generation AND current deadline under one lock.
        if slot.timer.as_ref().map(|(id, _)| id.as_str()) != Some(sweep_id)
            || !slot
                .active
                .as_ref()
                .is_some_and(|active| active.id == sweep_id && now >= active.deadline)
        {
            return false;
        }
        slot.finish();
        true
    }
    fn arm_inventory_expiry(self: &Arc<Self>, slot: &mut InventorySlot, sweep_id: &str) {
        if slot.timer.as_ref().is_some_and(|(id, _)| id == sweep_id) {
            return;
        }
        if let Some((_, source)) = slot.timer.take() {
            source.destroy();
        }
        let source = self.inventory_expiry_source(sweep_id, std::time::Duration::from_secs(1));
        source.attach(Some(&webkit2gtk::glib::MainContext::default()));
        slot.timer = Some((sweep_id.to_owned(), source));
    }
    fn inventory_expiry_source(
        self: &Arc<Self>,
        sweep_id: &str,
        interval: std::time::Duration,
    ) -> webkit2gtk::glib::Source {
        let weak = Arc::downgrade(self);
        let generation = sweep_id.to_owned();
        webkit2gtk::glib::source::timeout_source_new(
            interval,
            Some("programmable-notes-inventory-expiry"),
            webkit2gtk::glib::Priority::DEFAULT,
            move || {
                use webkit2gtk::glib::ControlFlow;
                let Some(session) = weak.upgrade() else {
                    return ControlFlow::Break;
                };
                if session.expire_inventory(&generation, std::time::Instant::now()) {
                    return ControlFlow::Break;
                }
                let Ok(slot) = session.inventory.try_lock() else {
                    return ControlFlow::Continue;
                };
                if slot.timer.as_ref().is_some_and(|(id, _)| id == &generation)
                    && slot
                        .active
                        .as_ref()
                        .is_some_and(|active| active.id == generation)
                {
                    ControlFlow::Continue
                } else {
                    ControlFlow::Break
                }
            },
        )
    }
    fn handle_inventory(
        self: &Arc<Self>,
        input: VaultInventoryInput,
        now: std::time::Instant,
    ) -> Result<VaultInventoryReply, String> {
        if self.replaced.load(Ordering::SeqCst) || input.vault_id() != self.info.vault_id {
            return Err("Unknown or replaced vault inventory scope.".into());
        }
        let mut slot = self
            .inventory
            .lock()
            .map_err(|_| "Vault inventory state unavailable.")?;
        if self.replaced.load(Ordering::SeqCst) {
            slot.finish();
            return Err("Vault inventory scope was replaced.".into());
        }
        let mut active = match input {
            VaultInventoryInput::Retire { sweep_id, .. } => {
                if !inventory_token(&sweep_id) {
                    return Err("Invalid inventory sweep identity.".into());
                }
                if slot
                    .active
                    .as_ref()
                    .is_some_and(|active| active.id == sweep_id)
                {
                    slot.finish();
                } else if slot.known_retired.as_ref() != Some(&sweep_id) {
                    return Err("Unknown inventory sweep identity.".into());
                }
                return Ok(VaultInventoryReply::Retired {
                    vault_id: self.info.vault_id.clone(),
                    sweep_id,
                });
            }
            VaultInventoryInput::Start { .. } => {
                slot.finish();
                let id = native_documents::new_vault_session_token()
                    .map_err(|error| error.to_string())?;
                let sweep = self
                    .vault
                    .begin_inventory()
                    .map_err(|error| error.to_string())?;
                ActiveInventory {
                    id,
                    cursor: String::new(),
                    sequence: 0,
                    deadline: now + INVENTORY_IDLE_TTL,
                    sweep,
                }
            }
            VaultInventoryInput::Continue {
                sweep_id, cursor, ..
            } => {
                if !inventory_token(&sweep_id)
                    || !inventory_token(&cursor)
                    || !slot
                        .active
                        .as_ref()
                        .is_some_and(|active| active.id == sweep_id && active.cursor == cursor)
                {
                    return Err("Unknown, replayed or retired inventory continuation.".into());
                }
                if slot.active.as_ref().unwrap().deadline <= now {
                    slot.finish();
                    return Ok(VaultInventoryReply::Unstable {
                        vault_id: self.info.vault_id.clone(),
                        sweep_id,
                    });
                }
                slot.active.take().unwrap()
            }
        };
        let result = active.sweep.advance();
        if self.replaced.load(Ordering::SeqCst) {
            slot.finish_id(active.id);
            return Err("Vault inventory scope was replaced.".into());
        }
        let page = match result {
            Ok(page) => page,
            Err(native_documents::Error::Conflict) => {
                slot.finish_id(active.id.clone());
                return Ok(VaultInventoryReply::Unstable {
                    vault_id: self.info.vault_id.clone(),
                    sweep_id: active.id,
                });
            }
            Err(error) => {
                slot.finish_id(active.id);
                return Err(error.to_string());
            }
        };
        let sweep_id = active.id.clone();
        let sequence = active.sequence;
        let next_cursor = if page.complete {
            slot.finish_id(active.id);
            None
        } else {
            let cursor = match native_documents::new_vault_session_token() {
                Ok(cursor) => cursor,
                Err(error) => {
                    slot.finish_id(active.id);
                    return Err(error.to_string());
                }
            };
            active.cursor = cursor.clone();
            active.sequence += 1;
            active.deadline = now + INVENTORY_IDLE_TTL;
            slot.active = Some(active);
            self.arm_inventory_expiry(&mut slot, &sweep_id);
            Some(cursor)
        };
        Ok(VaultInventoryReply::Page {
            vault_id: self.info.vault_id.clone(),
            sweep_id,
            sequence,
            entries: page.entries,
            next_cursor,
        })
    }
}
impl Documents {
    #[cfg(target_os = "linux")]
    fn activate_vault(
        &self,
        selected: Option<(native_documents::Vault, String)>,
    ) -> Result<Option<VaultInfo>, String> {
        let Some((vault, display_path)) = selected else {
            return Ok(None);
        };
        let info = VaultInfo {
            vault_id: native_documents::new_vault_session_token()
                .map_err(|error| error.to_string())?,
            display_path,
            restore_path: None,
        };
        let mut current = self.vault.lock().map_err(|_| "Vault session unavailable")?;
        if let Some(previous) = current.as_ref() {
            previous.replaced.store(true, Ordering::SeqCst);
            if let Ok(mut slot) = previous.inventory.lock() {
                slot.finish();
            }
        }
        *current = Some(Arc::new(VaultSession {
            info: info.clone(),
            vault,
            inventory: Mutex::default(),
            attachments: Mutex::default(),
            replaced: AtomicBool::new(false),
        }));
        Ok(Some(info))
    }
    #[cfg(target_os = "linux")]
    fn capture_vault(&self, vault_id: &str) -> Result<Arc<VaultSession>, String> {
        self.vault
            .lock()
            .map_err(|_| "Vault session unavailable")?
            .as_ref()
            .filter(|session| session.info.vault_id == vault_id)
            .cloned()
            .ok_or_else(|| "Unknown or replaced vault session; select a vault again".into())
    }
    pub(crate) fn busy_for_install(&self) -> bool {
        self.close_gate
            .lock()
            .map_or(true, |gate| gate.busy_for_install())
            || self.dirty.load(Ordering::SeqCst)
            || self.client_busy.load(Ordering::SeqCst)
            || self.operations.load(Ordering::SeqCst) > 0
            || self.dialog.load(Ordering::SeqCst)
    }
    fn close_must_wait(&self) -> bool {
        self.operations.load(Ordering::SeqCst) > 0
            || (self.client_busy.load(Ordering::SeqCst)
                && !self.renderer_stopped.load(Ordering::SeqCst))
    }
    #[cfg(target_os = "linux")]
    fn renderer_stopped(&self) {
        if let Ok(mut gate) = self.close_gate.lock() {
            gate.renderer_stopped();
        }
        self.renderer_stopped.store(true, Ordering::SeqCst);
        self.client_busy.store(false, Ordering::SeqCst);
    }
}
struct Operation(Arc<Documents>);
impl Operation {
    fn new(docs: Arc<Documents>, installing: &AtomicBool) -> Result<Self, String> {
        // Installer sets its flag before inspecting operations. Sequential ordering
        // ensures either it sees this reservation or this reservation sees its flag.
        {
            let mut gate = docs
                .close_gate
                .lock()
                .map_err(|_| "Editor close gate unavailable")?;
            gate.reserve_authority()?;
            docs.operations.fetch_add(1, Ordering::SeqCst);
        }
        let operation = Self(docs);
        if installing.load(Ordering::SeqCst) {
            return Err("An update is installing; document operations are paused".into());
        }
        Ok(operation)
    }
}
impl Drop for Operation {
    fn drop(&mut self) {
        self.0.operations.fetch_sub(1, Ordering::SeqCst);
    }
}
fn operation(app: &AppHandle, docs: Arc<Documents>) -> Result<Operation, String> {
    let updates = app
        .try_state::<crate::updates::Updates>()
        .ok_or("Native update state unavailable; document operation refused")?;
    Operation::new(docs, &updates.installing)
}
pub(crate) struct Dialog(Arc<Documents>);
impl Dialog {
    pub(crate) fn acquire(docs: &Arc<Documents>) -> Result<Self, String> {
        let gate = docs
            .close_gate
            .lock()
            .map_err(|_| "Editor close gate unavailable")?;
        if gate.phase() == GuardPhase::Committing {
            return Err("Editor close commit is frozen; dialog refused".into());
        }
        if docs.dialog.swap(true, Ordering::SeqCst) {
            return Err("A native dialog is already open".into());
        }
        Ok(Self(docs.clone()))
    }
}
impl Drop for Dialog {
    fn drop(&mut self) {
        self.0.dialog.store(false, Ordering::SeqCst);
    }
}
fn editor(app: &AppHandle, window: &WebviewWindow, host: &Host) -> Result<Arc<Documents>, String> {
    authorize(window.label(), host.child)?;
    app.try_state::<Arc<Documents>>()
        .map(|d| d.inner().clone())
        .ok_or_else(|| "Native document state unavailable".into())
}
fn store(docs: &Documents) -> Result<std::sync::MutexGuard<'_, Store>, String> {
    docs.store
        .lock()
        .map_err(|_| "Document store unavailable; source retained".into())
}

/// Closed display-only patches; callers cannot supply a config path or persisted grant.
#[cfg(target_os = "linux")]
#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DesktopContextInput {
    Preferences {
        display: native_documents::context::DisplayPreferences,
    },
    Remember {
        vault_id: String,
        #[serde(deserialize_with = "required_context_path")]
        relative_path: Option<String>,
    },
}
#[cfg(target_os = "linux")]
fn required_context_path<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(d)
}
#[cfg(target_os = "linux")]
fn context_change(
    docs: &Documents,
    input: DesktopContextInput,
) -> Result<native_documents::context::ContextChange, String> {
    use native_documents::context::{ContextChange, VaultHint};
    match input {
        DesktopContextInput::Preferences { display } => Ok(ContextChange::Preferences(display)),
        DesktopContextInput::Remember {
            vault_id,
            relative_path,
        } => {
            let vault = docs.capture_vault(&vault_id)?;
            let hint = VaultHint {
                display_path: vault.info.display_path.clone(),
                relative_path,
            };
            if !hint.valid() {
                return Err("Workspace hint refused".into());
            }
            Ok(
                ContextChange::remember_authorized(hint.clone(), &vault.vault)
                    .unwrap_or(ContextChange::Remember(hint)),
            )
        }
    }
}
#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn desktop_context_read(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
) -> Result<native_documents::context::ContextRead, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs)?;
    let root = app
        .path()
        .app_config_dir()
        .map_err(|_| "Workspace context unavailable")?;
    tauri::async_runtime::spawn_blocking(move || {
        // Keep the native exclusion until physical I/O completes, including RPC loss.
        let _operation = operation;
        native_documents::context::read(&root).public_read()
    })
    .await
    .map_err(|_| "Workspace context read completion unavailable".into())
}
#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn desktop_context_write(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    input: DesktopContextInput,
) -> Result<native_documents::context::ContextWrite, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    // Derive labels only from a current OS-authorized scope, before config I/O.
    let change = context_change(&docs, input)?;
    let root = app
        .path()
        .app_config_dir()
        .map_err(|_| "Workspace context unavailable")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        native_documents::context::write(&root, change)
    })
    .await
    .map_err(|_| "Workspace context save completion unavailable".into())
}

#[cfg(target_os = "linux")]
#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DesktopRecentsInput {
    Read {
        vault_id: String,
    },
    Add {
        vault_id: String,
        relative_path: String,
    },
    Remove {
        vault_id: String,
        relative_path: String,
    },
    Move {
        vault_id: String,
        previous: String,
        destination: String,
    },
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn desktop_recents(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    input: DesktopRecentsInput,
) -> Result<Vec<String>, String> {
    use native_documents::context::{self, RecentChange};
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    let (vault_id, change) = match input {
        DesktopRecentsInput::Read { vault_id } => (vault_id, None),
        DesktopRecentsInput::Add {
            vault_id,
            relative_path,
        } => (vault_id, Some(RecentChange::Add(relative_path))),
        DesktopRecentsInput::Remove {
            vault_id,
            relative_path,
        } => (vault_id, Some(RecentChange::Remove(relative_path))),
        DesktopRecentsInput::Move {
            vault_id,
            previous,
            destination,
        } => (
            vault_id,
            Some(RecentChange::Move {
                previous,
                destination,
            }),
        ),
    };
    let vault = docs.capture_vault(&vault_id)?;
    let root = app
        .path()
        .app_config_dir()
        .map_err(|_| "Recent documents unavailable")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        match change {
            Some(change) => context::change_recents(&root, &vault.vault, change),
            None => context::recent_paths(&root, &vault.vault),
        }
    })
    .await
    .map_err(|_| "Recent documents completion unavailable".to_string())?
    .map_err(str::to_string)
}

#[cfg(target_os = "linux")]
fn pick_folder_from_home(
    app: &AppHandle,
    window: &WebviewWindow,
    title: &str,
) -> Result<Option<std::path::PathBuf>, String> {
    // GTK's Recent view can leave the folder picker without a usable selection.
    // Home is an initial view; the returned OS selection grants access.
    let start_directory = app
        .path()
        .home_dir()
        .map_err(|_| "Native home directory unavailable".to_string())?;
    app.dialog()
        .file()
        .set_parent(window)
        .set_title(title)
        .set_directory(start_directory)
        .blocking_pick_folder()
        .map(|selection| {
            selection
                .into_path()
                .map_err(|_| "Only local folders are supported".to_string())
        })
        .transpose()
}

/// A new root requires OS authorization. Startup may resume only an exact
/// previously authorized root from the private context. Neither takes a path.
#[tauri::command]
pub async fn choose_vault(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    restore: Option<bool>,
) -> Result<Option<VaultInfo>, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            let _dialog = Dialog::acquire(&docs)?;
            if restore == Some(true) {
                if docs
                    .vault
                    .lock()
                    .map_err(|_| "Vault session unavailable")?
                    .is_some()
                {
                    return Ok(None);
                }
                let root = app
                    .path()
                    .app_config_dir()
                    .map_err(|_| "Workspace context unavailable")?;
                let Some((vault, hint)) = native_documents::context::restore_vault(&root) else {
                    return Ok(None);
                };
                let mut info = docs.activate_vault(Some((vault, hint.display_path)))?;
                if let Some(info) = info.as_mut() {
                    info.restore_path = hint.relative_path;
                }
                return Ok(info);
            }
            let Some(path) = pick_folder_from_home(&app, &window, "Choose local vault")? else {
                return docs.activate_vault(None);
            };
            let vault = native_documents::Vault::select_authorized(&path)
                .map_err(|error| error.to_string())?;
            docs.activate_vault(Some((vault, path.to_string_lossy().into_owned())))
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (app, window, docs, restore);
            Err("Native vaults currently require Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn vault_inventory(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    input: VaultInventoryInput,
) -> Result<VaultInventoryReply, String> {
    // Correctly shaped child/foreign-window requests fail authorization first.
    let docs = editor(&app, &window, &host)?;
    // Retirement drops only already-owned cursor resources. It needs no new
    // filesystem operation and remains available during close/update exclusion.
    let operation = if input.is_retire() {
        None
    } else {
        Some(operation(&app, docs.clone())?)
    };
    #[cfg(target_os = "linux")]
    let captured = docs.capture_vault(input.vault_id())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            captured.handle_inventory(input, std::time::Instant::now())
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (docs, input);
            Err("Native vaults currently require Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn open_vault_sources(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    vault_id: String,
    paths: Vec<String>,
) -> Result<VaultDocuments, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    #[cfg(target_os = "linux")]
    let captured = docs.capture_vault(&vault_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            let result = store(&docs)?.open_vault(&captured.vault, &paths);
            vault_documents_outcome(captured.info.vault_id.clone(), paths, result)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (docs, vault_id, paths);
            Err("Native vaults currently require Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn create_vault_source(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    vault_id: String,
    path: String,
    source: String,
    copy: Option<ConflictCopyInput>,
) -> Result<CreateSourceReply, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    #[cfg(target_os = "linux")]
    let captured = docs.capture_vault(&vault_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            if let Some(copy) = copy {
                let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
                return copy_recovery::current(&docs, &captured, || {
                    let outcome = copy_recovery::dispatch(
                        &root,
                        &captured,
                        copy.operation_id,
                        &path,
                        &source,
                        copy.action,
                    );
                    Ok(CreateSourceReply::Copy {
                        vault_id: captured.info.vault_id.clone(),
                        path,
                        operation_id: copy.operation_id,
                        outcome,
                    })
                });
            }
            let result = store(&docs)?.create_vault(&captured.vault, &path, &source);
            vault_created_outcome(captured.info.vault_id.clone(), path, result)
                .map(CreateSourceReply::Document)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (docs, vault_id, path, source, copy);
            Err("Native vaults currently require Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn create_vault_directory(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    input: VaultDirectoryInput,
) -> Result<VaultDirectoryReply, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    #[cfg(target_os = "linux")]
    let captured = capture_directory_scope(&docs, &input)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            let result = captured.vault.create_directory(&input.path);
            vault_directory_outcome(input, result)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (docs, input);
            Err("Native vaults currently require Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}
#[cfg(target_os = "linux")]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VaultImportInput {
    vault_id: String,
    #[serde(default)]
    kind: VaultImportKind,
}

#[cfg(target_os = "linux")]
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum VaultImportKind {
    #[default]
    Files,
    Folder,
}

#[cfg(target_os = "linux")]
#[derive(Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum VaultImportReply {
    Cancelled,
    Refused {
        reason: &'static str,
    },
    Finished {
        vault_id: String,
        files: Vec<native_documents::ImportedSource>,
    },
    #[serde(rename = "folderImported")]
    FolderImported {
        vault_id: String,
        folder: String,
        paths: Vec<String>,
    },
    Unconfirmed,
}

fn pick_source_files(
    app: &AppHandle,
    window: &WebviewWindow,
    title: &str,
) -> Result<Option<Vec<std::path::PathBuf>>, String> {
    let extensions = native_documents::source_extension_variants();
    let extension_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
    app.dialog()
        .file()
        .set_parent(window)
        .set_title(title)
        .add_filter("MDX and source modules", &extension_refs)
        .blocking_pick_files()
        .map(|items| {
            items
                .into_iter()
                .map(|path| {
                    path.into_path()
                        .map_err(|_| "Only local source files are supported".into())
                })
                .collect()
        })
        .transpose()
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn import_vault_sources(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    input: VaultImportInput,
) -> Result<VaultImportReply, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    let Ok(vault) = docs.capture_vault(&input.vault_id) else {
        return Ok(VaultImportReply::Refused {
            reason: "Choose an authorized vault before importing.",
        });
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let _dialog = Dialog::acquire(&docs)?;
        if matches!(input.kind, VaultImportKind::Folder) {
            return Ok(import_source_folder(&app, &window, &docs, &vault));
        }
        let paths = match pick_source_files(&app, &window, "Import files into vault") {
            Ok(Some(paths)) => paths,
            Ok(None) => return Ok(VaultImportReply::Cancelled),
            Err(_) => {
                return Ok(VaultImportReply::Refused {
                    reason: "Choose local source files.",
                })
            }
        };
        let batch = match native_documents::PreparedImport::from_selection(&paths) {
            Ok(batch) => batch,
            Err(native_documents::Error::Rejected(reason)) => {
                return Ok(VaultImportReply::Refused { reason })
            }
            Err(_) => {
                return Ok(VaultImportReply::Refused {
                    reason: "A selected file could not be read safely.",
                })
            }
        };
        Ok(publish_current_import(&docs, &vault, batch))
    })
    .await
    .map_err(|_| "Import completion could not be verified".to_string())?
}

#[cfg(target_os = "linux")]
fn import_source_folder(
    app: &AppHandle,
    window: &WebviewWindow,
    docs: &Documents,
    vault: &Arc<VaultSession>,
) -> VaultImportReply {
    use native_documents::Error;
    let path = match pick_folder_from_home(app, window, "Import source folder into vault") {
        Ok(Some(path)) => path,
        Ok(None) => return VaultImportReply::Cancelled,
        Err(_) => {
            return VaultImportReply::Refused {
                reason: "Choose a local source folder.",
            }
        }
    };
    let prepared = match native_documents::PreparedFolderImport::from_selection(&path) {
        Ok(prepared) => prepared,
        Err(Error::Rejected(reason)) => return VaultImportReply::Refused { reason },
        Err(_) => {
            return VaultImportReply::Refused {
                reason: "The selected folder could not be read safely.",
            }
        }
    };
    copy_recovery::current(docs, vault, || {
        Ok(match vault.vault.publish_folder_import(prepared) {
            Ok(result) => VaultImportReply::FolderImported {
                vault_id: vault.info.vault_id.clone(),
                folder: result.folder,
                paths: result.paths,
            },
            Err(Error::Conflict) => VaultImportReply::Refused {
                reason: "A file or folder with that name already exists in this vault.",
            },
            Err(Error::PublicationUncertain(_)) => VaultImportReply::Unconfirmed,
            Err(Error::Rejected(reason)) => VaultImportReply::Refused { reason },
            Err(_) => VaultImportReply::Refused {
                reason: "The source folder could not be imported safely.",
            },
        })
    })
    .unwrap_or(VaultImportReply::Refused {
        reason: "The selected vault changed during import.",
    })
}

#[cfg(target_os = "linux")]
fn publish_current_import(
    docs: &Documents,
    vault: &Arc<VaultSession>,
    batch: native_documents::PreparedImport,
) -> VaultImportReply {
    copy_recovery::current(docs, vault, || {
        Ok(VaultImportReply::Finished {
            vault_id: vault.info.vault_id.clone(),
            files: vault.vault.publish_import(batch),
        })
    })
    .unwrap_or(VaultImportReply::Refused {
        reason: "The selected vault changed during import.",
    })
}

#[tauri::command]
pub async fn open_documents(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
) -> Result<Vec<Document>, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let _dialog = Dialog::acquire(&docs)?;
        let Some(paths) = pick_source_files(&app, &window, "Open documents and modules")? else {
            return Ok(Vec::new());
        };
        let result = store(&docs)?.open(&paths).map_err(|e| e.to_string());
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Only the trusted editor's OS dialog may grant a folder; no renderer path argument.
#[tauri::command]
pub async fn open_notes_folder(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
) -> Result<Vec<Document>, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let _dialog = Dialog::acquire(&docs)?;
        let Some(selected) = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Open notes folder")
            .blocking_pick_folder()
        else {
            return Ok(Vec::new());
        };
        let path = selected
            .into_path()
            .map_err(|_| "Only local folders are supported".to_string())?;
        let result = store(&docs)?.open_folder(&path).map_err(|e| e.to_string());
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(Serialize)]
#[serde(untagged)]
pub enum SaveDocumentError {
    Conflict {
        code: &'static str,
        id: String,
        revision: String,
    },
    Other(String),
}

impl From<String> for SaveDocumentError {
    fn from(message: String) -> Self {
        Self::Other(message)
    }
}

#[tauri::command]
pub async fn save_document(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    id: String,
    revision: String,
    source: String,
) -> Result<Saved, SaveDocumentError> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let result = store(&docs)?
            .save(&id, &revision, &source)
            .map_err(|error| match error {
                native_documents::Error::Conflict => SaveDocumentError::Conflict {
                    code: "external-change",
                    id,
                    revision,
                },
                error => SaveDocumentError::Other(error.to_string()),
            });
        result
    })
    .await
    .map_err(|e| SaveDocumentError::Other(e.to_string()))?
}
#[tauri::command]
pub async fn save_document_as(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    name: String,
    source: String,
) -> Result<Option<Document>, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    if source.len() > native_documents::MAX_SOURCE_BYTES {
        return Err("File exceeds 500 KB limit".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let _dialog = Dialog::acquire(&docs)?;
        let extensions = native_documents::source_extension_variants();
        let extension_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
        let suggestion = std::path::Path::new(&name)
            .file_name().and_then(|n| n.to_str()).unwrap_or("note.mdx");
        let Some(selected) = app.dialog().file().set_parent(&window)
            .set_title("Save source as").set_file_name(suggestion)
            .add_filter("MDX and source modules", &extension_refs)
            .blocking_save_file() else { return Ok(None); };
        let path = selected.into_path().map_err(|_| "Only local source files are supported")?;
        #[cfg(target_os = "linux")]
        {
            let pending = store(&docs)?.prepare_save_as(&path).map_err(|e| e.to_string())?;
            if pending.exists() && !app.dialog()
                .message("Replace the selected file? Its current contents will be replaced by this source.")
                .title("Replace source file").parent(&window)
                .buttons(MessageDialogButtons::OkCancel).blocking_show() {
                return Ok(None);
            }
            let result = store(&docs)?.commit_save_as(pending, &source)
                .map(Some).map_err(|e| e.to_string());
            result
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = path;
            Err("Native document persistence currently requires Linux".into())
        }
    }).await.map_err(|e| e.to_string())?
}
#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceExportOutcome {
    Exported,
    Cancelled,
    Occupied,
    Refused,
    Uncertain,
}

#[tauri::command]
pub async fn export_note_source(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    name: String,
    source: String,
) -> Result<SourceExportOutcome, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    if source.len() > native_documents::MAX_SOURCE_BYTES {
        return Ok(SourceExportOutcome::Refused);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            let _dialog = Dialog::acquire(&docs)?;
            let Ok(selected) = pick_folder_from_home(&app, &window, "Choose source export folder")
            else {
                return Ok(SourceExportOutcome::Refused);
            };
            let Some(path) = selected else {
                return Ok(SourceExportOutcome::Cancelled);
            };
            let Ok(folder) = native_documents::Vault::select_authorized(&path) else {
                return Ok(SourceExportOutcome::Refused);
            };
            Ok(match folder.export_note(&name, &source) {
                Ok(true) => SourceExportOutcome::Exported,
                Ok(false) | Err(native_documents::Error::PublicationUncertain(_)) => {
                    SourceExportOutcome::Uncertain
                }
                Err(native_documents::Error::Conflict) => SourceExportOutcome::Occupied,
                Err(_) => SourceExportOutcome::Refused,
            })
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (app, window, name);
            Err("Native source export currently requires Linux".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn observe_document(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    id: String,
    revision: String,
) -> Result<native_documents::Observation, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            Ok(store(&docs)?
                .observe(&id, &revision)
                .unwrap_or_else(|error| native_documents::Observation::unavailable(&error)))
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (id, revision);
            Err("Native document observation currently requires Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn watch_document(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    id: String,
    revision: String,
) -> Result<String, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            store(&docs)?
                .watch(&id, &revision)
                .map_err(|error| error.to_string())
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (id, revision);
            Err("Native document observation currently requires Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn poll_document_watch(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    id: String,
    watch_id: String,
) -> Result<bool, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            store(&docs)?
                .poll_watch(&id, &watch_id)
                .map_err(|error| error.to_string())
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (id, watch_id);
            Err("Native document observation currently requires Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn unwatch_document(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    id: String,
    watch_id: String,
) -> Result<(), String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            store(&docs)?
                .unwatch(&id, &watch_id)
                .map_err(|error| error.to_string())
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (id, watch_id);
            Err("Native document observation currently requires Linux".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn reopen_document(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    id: String,
    revision: String,
) -> Result<Document, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            let result = store(&docs)?
                .reopen(&id, &revision)
                .map_err(|e| e.to_string());
            result
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (id, revision);
            Err("Native document persistence currently requires Linux".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn close_document(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    id: String,
) -> Result<(), String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let result = store(&docs)?.close(&id).map_err(|e| e.to_string());
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn confirm_discard(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
) -> Result<bool, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        let _dialog = Dialog::acquire(&docs)?;
        Ok(app
            .dialog()
            .message("Discard unsaved changes to this source?")
            .title("Unsaved source")
            .parent(&window)
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn set_documents_dirty(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    dirty: bool,
    busy: bool,
) -> Result<(), String> {
    let docs = editor(&app, &window, &host)?;
    docs.dirty.store(dirty, Ordering::SeqCst);
    docs.client_busy.store(busy, Ordering::SeqCst);
    Ok(())
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorCloseState {
    version: u8,
    epoch: String,
    phase: &'static str,
    request: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EditorCloseAction {
    Cancel,
    Commit,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorCloseResolution {
    status: &'static str,
    epoch: String,
    request: String,
    reason: Option<&'static str>,
    state: EditorCloseState,
}
fn close_state(gate: &CloseGate) -> Result<EditorCloseState, String> {
    Ok(EditorCloseState {
        version: 1,
        epoch: gate
            .epoch()
            .ok_or("Editor close guard is not enabled")?
            .into(),
        phase: match gate.phase() {
            GuardPhase::Idle => "idle",
            GuardPhase::Requested => "requested",
            GuardPhase::Committing => "committing",
            GuardPhase::Uncertain => "uncertain",
        },
        request: gate.request().map(String::from),
    })
}
fn close_busy(app: &AppHandle, docs: &Documents, negotiating: bool) -> Result<GuardBusy, String> {
    let updates = app
        .try_state::<crate::updates::Updates>()
        .ok_or("Native update state unavailable; editor close refused")?;
    Ok(GuardBusy {
        operations: docs.operations.load(Ordering::SeqCst),
        dialog: docs.dialog.load(Ordering::SeqCst),
        installing: crate::editor_close::update_blocks_close(
            updates.installing.load(Ordering::SeqCst),
            updates.close_must_wait(),
            negotiating,
        ),
        renderer_stopped: docs.renderer_stopped.load(Ordering::SeqCst),
    })
}
#[tauri::command]
pub fn enable_editor_close_guard(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    version: u8,
) -> Result<EditorCloseState, String> {
    let docs = editor(&app, &window, &host)?;
    let mut gate = docs
        .close_gate
        .lock()
        .map_err(|_| "Editor close gate unavailable")?;
    let epoch = native_documents::new_vault_session_token()
        .map_err(|_| "Editor close entropy unavailable")?;
    gate.enable(version, epoch, close_busy(&app, &docs, true)?)?;
    close_state(&gate)
}
#[tauri::command]
pub fn editor_close_state(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    epoch: String,
) -> Result<EditorCloseState, String> {
    let docs = editor(&app, &window, &host)?;
    let gate = docs
        .close_gate
        .lock()
        .map_err(|_| "Editor close gate unavailable")?;
    gate.verify_epoch(&epoch)?;
    close_state(&gate)
}
#[tauri::command]
pub fn resolve_editor_close(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    epoch: String,
    request: String,
    action: EditorCloseAction,
) -> Result<EditorCloseResolution, String> {
    let docs = editor(&app, &window, &host)?;
    let mut gate = docs
        .close_gate
        .lock()
        .map_err(|_| "Editor close gate unavailable")?;
    gate.verify_epoch(&epoch)?;
    let commit = matches!(action, EditorCloseAction::Commit);
    let reason = gate
        .resolve(
            &epoch,
            &request,
            if commit {
                GuardAction::Commit
            } else {
                GuardAction::Cancel
            },
            close_busy(&app, &docs, false)?,
        )
        .err();
    let state = close_state(&gate)?;
    drop(gate);
    if reason.is_none() && commit {
        let native = window.clone();
        let held = docs.clone();
        // The permit is consumed by CloseRequested, never by destroying the window.
        if app
            .run_on_main_thread(move || {
                if native.close().is_err() {
                    if let Ok(mut gate) = held.close_gate.lock() {
                        gate.mark_uncertain();
                    }
                }
            })
            .is_err()
        {
            if let Ok(mut gate) = docs.close_gate.lock() {
                gate.mark_uncertain();
            }
            return Err("Native close dispatch is uncertain".into());
        }
    }
    Ok(EditorCloseResolution {
        status: if reason.is_some() {
            "refused"
        } else if commit {
            "committing"
        } else {
            "cancelled"
        },
        epoch,
        request,
        reason,
        state,
    })
}

/// Frontend work cannot continue after its renderer has terminated. Rust-side
/// operation counts and the last dirty-source state remain authoritative.
#[cfg(target_os = "linux")]
pub(crate) fn editor_renderer_stopped(app: &AppHandle) {
    if let Some(docs) = app.try_state::<Arc<Documents>>() {
        docs.renderer_stopped();
    }
}

pub fn close_requested(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "editor" {
        return;
    }
    let tauri::WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    let Some(state) = window.app_handle().try_state::<Arc<Documents>>() else {
        return;
    };
    let docs = state.inner().clone();
    {
        let Ok(mut gate) = docs.close_gate.lock() else {
            api.prevent_close();
            return;
        };
        let Ok(busy) = close_busy(window.app_handle(), &docs, false) else {
            api.prevent_close();
            return;
        };
        let request = if gate.guarded() && gate.phase() == GuardPhase::Idle {
            native_documents::new_vault_session_token().ok()
        } else {
            None
        };
        match gate.close(request, busy) {
            GuardDecision::Permit => return,
            GuardDecision::Prevent => {
                api.prevent_close();
                return;
            }
            GuardDecision::Legacy => {}
        }
    }
    let updating = window
        .app_handle()
        .try_state::<crate::updates::Updates>()
        .is_some_and(|updates| updates.close_must_wait());
    if docs.close_must_wait() || updating {
        api.prevent_close();
        let Ok(dialog) = Dialog::acquire(&docs) else {
            return;
        };
        window
            .app_handle()
            .dialog()
            .message(
                "A file or update operation is still running. Finish or cancel it before closing.",
            )
            .title("Operation in progress")
            .parent(window)
            .show(move |_| {
                let _dialog = dialog;
            });
        return;
    }
    if docs.dirty.load(Ordering::SeqCst) {
        api.prevent_close();
        let Ok(dialog) = Dialog::acquire(&docs) else {
            return;
        };
        let window = window.clone();
        window
            .app_handle()
            .dialog()
            .message("Discard unsaved changes and close Programmable Notes?")
            .title("Unsaved source")
            .parent(&window)
            .buttons(MessageDialogButtons::OkCancel)
            .show(move |confirmed| {
                let _dialog = dialog;
                if confirmed {
                    if let Ok(gate) = docs.close_gate.lock() {
                        if !gate.guarded() {
                            let _ = window.destroy();
                        }
                    }
                }
            });
    }
}

#[tauri::command]
pub async fn recovery_draft(
    app: AppHandle,
    window: WebviewWindow,
    host: tauri::State<'_, Host>,
    action: String,
    source: Option<String>,
    input: Option<serde_json::Value>,
    file: Option<String>,
) -> Result<serde_json::Value, String> {
    let docs = editor(&app, &window, &host)?;
    let operation = operation(&app, docs.clone())?;
    #[cfg(target_os = "linux")]
    if action == "conflict-copy-recovery" {
        if file.is_some() || source.is_some() {
            return Err("Unexpected copy recovery arguments".into());
        }
        let request: copy_recovery::Request =
            serde_json::from_value(input.ok_or("Missing copy recovery request")?)
                .map_err(|_| "Invalid copy recovery request")?;
        let captured = docs.capture_vault(request.vault_id())?;
        let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
        return tauri::async_runtime::spawn_blocking(move || {
            let _operation = operation;
            copy_recovery::current(&docs, &captured, || {
                copy_recovery::recover(&root, &captured, request)
            })
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = operation;
        #[cfg(target_os = "linux")]
        {
            let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let directory = root.join("recovery");
            if matches!(action.as_str(), "list" | "restore-version") {
                let recovery = native_documents::snapshots::Recovery::open_readonly(&directory)?;
                if action == "list" {
                    return match recovery {
                        Some(store) => serde_json::to_value(store.list()?).map_err(|e|e.to_string()),
                        None => Ok(serde_json::json!({"snapshots":[],"errors":[],"capacityExceeded":false})),
                    };
                }
                let store = recovery.ok_or("Recovery version is unavailable")?;
                let (snapshot, source) = store.read_version(&file.ok_or("Missing version identifier")?)?;
                return Ok(serde_json::json!({"name":snapshot.metadata.name,"source":source,"snapshot":snapshot}));
            }
            std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
            if matches!(action.as_str(), "keep"|"restore"|"delete") {
                return serde_json::to_value(native_documents::draft::recovery_draft(&directory,&action,source.as_deref())?).map_err(|e|e.to_string());
            }
            let mut recovery = native_documents::snapshots::Recovery::open(&directory)?;
            let value = match action.as_str() {
                "append" => {
                    let input: native_documents::snapshots::Input = serde_json::from_value(input.ok_or("Missing snapshot input")?).map_err(|e|e.to_string())?;
                    serde_json::to_value(recovery.append(input)?)
                },
                "delete-version" => { recovery.remove(&file.ok_or("Missing version identifier")?)?; Ok(serde_json::Value::Null) },
                "migrate" => serde_json::to_value(recovery.migrate_legacy()?),
                _ => return Err("Unknown recovery action".into()),
            };
            value.map_err(|e:serde_json::Error|e.to_string())
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (app, action, source, input, file);
            Err("Native recovery currently requires Linux".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    struct VaultFixture(std::path::PathBuf);
    impl VaultFixture {
        fn new() -> Self {
            let root = std::path::PathBuf::from("/tmp").join(format!(
                "pn-native-vault-{}",
                native_documents::new_vault_session_token().unwrap()
            ));
            std::fs::create_dir(&root).unwrap();
            Self(root)
        }
        fn selected(&self) -> (native_documents::Vault, String) {
            (
                native_documents::Vault::select_authorized(&self.0).unwrap(),
                self.0.display().to_string(),
            )
        }
    }
    impl Drop for VaultFixture {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }
    #[test]
    fn lost_copy_delivery_survives_real_process_exit_before_acknowledgement() {
        use copy_recovery::{dispatch, recover, Request};
        use std::process::Command;
        const WORKER: &str = "PN_TEST_COPY_EXIT_FIXTURE";
        let capture = |docs: &Documents, folder: &std::path::Path| {
            let vault = native_documents::Vault::select_authorized(folder).unwrap();
            let info = docs
                .activate_vault(Some((vault, folder.display().to_string())))
                .unwrap()
                .unwrap();
            docs.capture_vault(&info.vault_id).unwrap()
        };
        if let Some(fixture) = std::env::var_os(WORKER) {
            let fixture = std::path::PathBuf::from(fixture);
            let docs = Documents::default();
            let session = capture(&docs, &fixture.join("vault"));
            assert!(matches!(
                dispatch(
                    &fixture.join("state"),
                    &session,
                    1,
                    "rescued.md",
                    "local\r\n",
                    native_documents::CopyAction::Publish
                ),
                native_documents::CopyOutcome::Created { .. }
            ));
            std::process::exit(31);
        }
        let fixture = VaultFixture::new();
        let vault = fixture.0.join("vault");
        std::fs::create_dir(&vault).unwrap();
        std::fs::write(vault.join("original.md"), b"external\r\n").unwrap();
        let status=Command::new(std::env::current_exe().unwrap())
            .args(["--exact","documents::tests::lost_copy_delivery_survives_real_process_exit_before_acknowledgement"])
            .env(WORKER,&fixture.0).status().unwrap();
        assert_eq!(status.code(), Some(31));
        let docs = Documents::default();
        let session = capture(&docs, &vault);
        let root = fixture.0.join("state");
        let vault_id = session.info.vault_id.clone();
        let catalog = recover(
            &root,
            &session,
            Request::List {
                vault_id: vault_id.clone(),
            },
        )
        .unwrap();
        let entries = catalog["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        let attempt_id = entries[0]["attemptId"].as_str().unwrap().to_owned();
        let inspected = recover(
            &root,
            &session,
            Request::Inspect {
                vault_id: vault_id.clone(),
                attempt_id: attempt_id.clone(),
            },
        )
        .unwrap();
        assert_eq!(inspected["entry"]["contents"], "match");
        assert_eq!(inspected["entry"]["source"], "local\r\n");
        recover(
            &root,
            &session,
            Request::Acknowledge {
                vault_id,
                attempt_id,
            },
        )
        .unwrap();
        assert_eq!(
            std::fs::read(vault.join("original.md")).unwrap(),
            b"external\r\n"
        );
        assert_eq!(
            std::fs::read(vault.join("rescued.md")).unwrap(),
            b"local\r\n"
        );
    }

    #[test]
    fn inspection_before_delivery_is_acknowledged_and_late_publish_cannot_create() {
        use copy_recovery::{dispatch, recover, Request};
        let files = VaultFixture::new();
        let state = VaultFixture::new();
        let docs = Documents::default();
        let info = docs
            .activate_vault(Some(files.selected()))
            .unwrap()
            .unwrap();
        let session = docs.capture_vault(&info.vault_id).unwrap();
        let inspect = dispatch(
            &state.0,
            &session,
            1,
            "copy.md",
            "local",
            native_documents::CopyAction::Inspect,
        );
        assert!(matches!(
            inspect,
            native_documents::CopyOutcome::Inspected {
                contents: native_documents::CopyContents::NotDispatched
            }
        ));
        let result = recover(
            &state.0,
            &session,
            Request::AckLive {
                vault_id: info.vault_id,
                operation_id: 1,
            },
        )
        .unwrap();
        assert_eq!(result["operationId"], 1);
        assert_eq!(
            dispatch(
                &state.0,
                &session,
                1,
                "copy.md",
                "local",
                native_documents::CopyAction::Publish
            ),
            native_documents::CopyOutcome::Uncertain
        );
        assert!(!files.0.join("copy.md").exists());
    }

    #[test]
    fn copy_recovery_reads_wait_for_a_brief_writer_without_replaying_work() {
        let files = VaultFixture::new();
        let state = VaultFixture::new();
        std::fs::write(files.0.join("note.md"), b"unchanged\r\n").unwrap();
        let docs = Documents::default();
        let info = docs
            .activate_vault(Some(files.selected()))
            .unwrap()
            .unwrap();
        let session = docs.capture_vault(&info.vault_id).unwrap();
        let held = native_documents::copy_journal::CopyJournal::open(&state.0).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            drop(held);
        });
        let result = copy_recovery::recover(
            &state.0,
            &session,
            copy_recovery::Request::List {
                vault_id: info.vault_id,
            },
        );
        release.join().unwrap();
        assert_eq!(result.unwrap()["entries"], serde_json::json!([]));
        assert_eq!(
            std::fs::read(files.0.join("note.md")).unwrap(),
            b"unchanged\r\n"
        );
        assert_eq!(
            std::fs::read_dir(state.0.join("conflict-copies-v1"))
                .unwrap()
                .count(),
            0
        );
    }

    #[test]
    fn copy_recovery_reads_do_not_bypass_a_held_or_unsafe_journal() {
        use std::os::unix::fs::PermissionsExt;
        let files = VaultFixture::new();
        let state = VaultFixture::new();
        std::fs::write(files.0.join("note.md"), b"unchanged\r\n").unwrap();
        let docs = Documents::default();
        let info = docs
            .activate_vault(Some(files.selected()))
            .unwrap()
            .unwrap();
        let session = docs.capture_vault(&info.vault_id).unwrap();
        let list = || {
            copy_recovery::recover(
                &state.0,
                &session,
                copy_recovery::Request::List {
                    vault_id: info.vault_id.clone(),
                },
            )
        };
        let held = native_documents::copy_journal::CopyJournal::open(&state.0).unwrap();
        let start = std::time::Instant::now();
        assert!(list().is_err());
        assert!(start.elapsed() < std::time::Duration::from_secs(1));
        drop(held);
        let directory = state.0.join("conflict-copies-v1");
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(list().is_err());
        assert_eq!(
            std::fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
            0o755
        );
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(list().unwrap()["entries"], serde_json::json!([]));
        assert_eq!(
            std::fs::read(files.0.join("note.md")).unwrap(),
            b"unchanged\r\n"
        );
        assert_eq!(std::fs::read_dir(directory).unwrap().count(), 0);
    }

    #[test]
    fn restarted_copy_recovery_uses_fresh_vault_and_keeps_original_bytes() {
        use copy_recovery::{current, dispatch, recover, Request};
        let files = VaultFixture::new();
        let state = VaultFixture::new();
        let decoy = VaultFixture::new();
        let docs = Documents::default();
        let choose = |folder: &VaultFixture| {
            let info = docs
                .activate_vault(Some(folder.selected()))
                .unwrap()
                .unwrap();
            docs.capture_vault(&info.vault_id).unwrap()
        };
        let original = files.0.join("note.md");
        std::fs::write(&original, b"disk\r\n").unwrap();
        let first = choose(&files);
        assert!(matches!(
            dispatch(
                &state.0,
                &first,
                1,
                "rescue.md",
                "local\r\n",
                native_documents::CopyAction::Publish
            ),
            native_documents::CopyOutcome::Created { .. }
        ));
        // Simulate a lost frontend acknowledgement and a different OS selection.
        let other = choose(&decoy);
        assert!(current(&docs, &first, || Ok(())).is_err());
        let list = |session: &VaultSession| {
            recover(
                &state.0,
                session,
                Request::List {
                    vault_id: session.info.vault_id.clone(),
                },
            )
            .unwrap()
        };
        assert_eq!(list(&other)["entries"], serde_json::json!([]));
        let reopened = choose(&files);
        let entries = list(&reopened);
        assert_eq!(entries["entries"].as_array().unwrap().len(), 1);
        assert_eq!(entries["entries"][0]["path"], "rescue.md");
        let attempt_id = entries["entries"][0]["attemptId"]
            .as_str()
            .unwrap()
            .to_owned();
        let vault_id = reopened.info.vault_id.clone();
        let receipt = recover(
            &state.0,
            &reopened,
            Request::Inspect {
                vault_id: vault_id.clone(),
                attempt_id: attempt_id.clone(),
            },
        )
        .unwrap();
        assert_eq!(receipt["entry"]["source"], "local\r\n");
        assert_eq!(receipt["entry"]["contents"], "match");
        recover(
            &state.0,
            &reopened,
            Request::Acknowledge {
                vault_id,
                attempt_id,
            },
        )
        .unwrap();
        assert_eq!(list(&reopened)["entries"], serde_json::json!([]));
        assert_eq!(std::fs::read(original).unwrap(), b"disk\r\n");
        assert_eq!(
            std::fs::read(files.0.join("rescue.md")).unwrap(),
            b"local\r\n"
        );
    }

    #[test]
    fn conflict_copy_input_has_closed_shape_and_result_is_scope_bound_without_a_grant() {
        let value = serde_json::json!({"action":"publish","operationId":9});
        assert!(serde_json::from_value::<ConflictCopyInput>(value.clone()).is_ok());
        for extra in ["path", "source", "grant", "root", "vaultId"] {
            let mut wrong = value.clone();
            wrong[extra] = serde_json::json!("unexpected");
            assert!(serde_json::from_value::<ConflictCopyInput>(wrong).is_err());
        }
        let wrong = serde_json::json!({"action":"overwrite","operationId":9});
        assert!(serde_json::from_value::<ConflictCopyInput>(wrong).is_err());
        let reply = CreateSourceReply::Copy {
            vault_id: "chosen".into(),
            path: "copy.md".into(),
            operation_id: 9,
            outcome: native_documents::CopyOutcome::Created {
                durability_warning: true,
            },
        };
        assert_eq!(
            serde_json::to_value(reply).unwrap(),
            serde_json::json!({
                "status":"created", "vaultId":"chosen", "path":"copy.md", "operationId":9, "durabilityWarning":true
            })
        );
    }
    const DIRECTORY_OPERATION: &str = "0123456789abcdef0123456789abcdef";
    fn directory_input(vault_id: &str, path: &str) -> VaultDirectoryInput {
        VaultDirectoryInput {
            vault_id: vault_id.into(),
            operation_id: DIRECTORY_OPERATION.into(),
            path: path.into(),
        }
    }
    #[test]
    fn directory_input_is_closed_and_operation_identity_never_confers_vault_authority() {
        let base = serde_json::json!({"vaultId":"forged", "operationId":DIRECTORY_OPERATION,"path":"folder"});
        assert!(serde_json::from_value::<VaultDirectoryInput>(base.clone()).is_ok());
        for key in ["source", "grant", "root", "displayPath", "unknown"] {
            let mut value = base.clone();
            value[key] = serde_json::json!("not authority");
            assert!(serde_json::from_value::<VaultDirectoryInput>(value).is_err());
        }
        for key in ["vaultId", "operationId", "path"] {
            let mut value = base.clone();
            value.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<VaultDirectoryInput>(value).is_err());
        }
        let fixture = VaultFixture::new();
        let docs = Documents::default();
        let (vault, label) = fixture.selected();
        let selected = docs.activate_vault(Some((vault, label))).unwrap().unwrap();
        for id in [
            "",
            "ABCDEF0123456789abcdef0123456789ab",
            "../folder",
            "0123456789abcdef0123456789abcde",
        ] {
            let mut input = directory_input(&selected.vault_id, "folder");
            input.operation_id = id.into();
            assert!(capture_directory_scope(&docs, &input).is_err());
        }
        assert!(capture_directory_scope(&docs, &directory_input("forged", "folder")).is_err());
        assert!(std::fs::read_dir(&fixture.0).unwrap().next().is_none());
        assert!(
            capture_directory_scope(&docs, &directory_input(&selected.vault_id, "folder")).is_ok()
        );
        assert!(authorize("preview", false).is_err());
        assert!(authorize("editor", true).is_err());
        assert!(authorize("foreign", false).is_err());
    }
    #[test]
    fn directory_outcomes_are_closed_scoped_and_keep_publication_uncertain() {
        for (code, error) in domain_refusals() {
            let input = directory_input("scope", "folder");
            let reply = vault_directory_outcome(input, Err(error)).unwrap();
            assert_eq!(
                serde_json::to_value(reply).unwrap(),
                serde_json::json!({
                    "status":"refused","vaultId":"scope","operationId":DIRECTORY_OPERATION,"path":"folder","code":code
                })
            );
        }
        for kind in [
            std::io::ErrorKind::PermissionDenied,
            std::io::ErrorKind::InvalidFilename,
            std::io::ErrorKind::Other,
        ] {
            let reply = vault_directory_outcome(
                directory_input("scope", "folder"),
                Err(native_documents::Error::PublicationUncertain(
                    std::io::Error::from(kind),
                )),
            )
            .unwrap();
            assert_eq!(
                serde_json::to_value(reply).unwrap(),
                serde_json::json!({
                    "status":"uncertain","vaultId":"scope","operationId":DIRECTORY_OPERATION,"path":"folder"
                })
            );
        }
        for durability_warning in [false, true] {
            let reply = vault_directory_outcome(
                directory_input("scope", "folder"),
                Ok(native_documents::CreatedDirectory {
                    logical_path: "folder".into(),
                    durability_warning,
                }),
            )
            .unwrap();
            assert_eq!(
                serde_json::to_value(reply).unwrap(),
                serde_json::json!({
                    "status":"created","vaultId":"scope","operationId":DIRECTORY_OPERATION,"directory":{"logicalPath":"folder","durabilityWarning":durability_warning}
                })
            );
        }
        assert!(vault_directory_outcome(
            directory_input("scope", "folder"),
            Err(native_documents::Error::UnknownGrant)
        )
        .is_err());
    }
    #[test]
    fn actual_directory_creation_refuses_collisions_paths_and_implicit_parents_without_source_grants(
    ) {
        let fixture = VaultFixture::new();
        std::fs::write(fixture.0.join("note.md"), b"\xef\xbb\xbfexact\r\n").unwrap();
        let (vault, _) = fixture.selected();
        for (path, status, code) in [
            ("../escape", "refused", "rejected"),
            ("missing/child", "refused", "io"),
            ("note.md", "refused", "conflict"),
        ] {
            let reply = vault_directory_outcome(
                directory_input("scope", path),
                vault.create_directory(path),
            )
            .unwrap();
            let json = serde_json::to_value(reply).unwrap();
            assert_eq!(json["status"], status);
            assert_eq!(json["code"], code);
        }
        let reply = vault_directory_outcome(
            directory_input("scope", "folder"),
            vault.create_directory("folder"),
        )
        .unwrap();
        assert_eq!(serde_json::to_value(reply).unwrap()["status"], "created");
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(fixture.0.join("folder"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::read(fixture.0.join("note.md")).unwrap(),
            b"\xef\xbb\xbfexact\r\n"
        );
        assert!(!fixture.0.join("missing").exists());
    }
    #[test]
    fn captured_directory_operation_keeps_admission_until_physical_worker_settles() {
        let fixture = VaultFixture::new();
        let replacement = VaultFixture::new();
        std::fs::write(replacement.0.join("outside-canary"), b"unchanged").unwrap();
        let docs = Arc::new(Documents::default());
        let (vault, label) = fixture.selected();
        let info = docs.activate_vault(Some((vault, label))).unwrap().unwrap();
        let input = directory_input(&info.vault_id, "folder");
        let captured = capture_directory_scope(&docs, &input).unwrap();
        let installing = AtomicBool::new(false);
        let operation = Operation::new(docs.clone(), &installing).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let _operation = operation;
            rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
            vault_directory_outcome(input, captured.vault.create_directory("folder"))
        });
        assert!(docs.close_must_wait() && docs.busy_for_install());
        let (vault, label) = replacement.selected();
        docs.activate_vault(Some((vault, label))).unwrap();
        assert!(docs.capture_vault(&info.vault_id).is_err());
        tx.send(()).unwrap();
        assert_eq!(
            serde_json::to_value(worker.join().unwrap().unwrap()).unwrap()["status"],
            "created"
        );
        assert!(fixture.0.join("folder").is_dir());
        assert!(!replacement.0.join("folder").exists());
        assert_eq!(
            std::fs::read(replacement.0.join("outside-canary")).unwrap(),
            b"unchanged"
        );
        assert!(!docs.close_must_wait() && !docs.busy_for_install());
        installing.store(true, Ordering::SeqCst);
        assert!(Operation::new(docs.clone(), &installing).is_err());
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
    }

    fn domain_refusals() -> Vec<(&'static str, native_documents::Error)> {
        vec![
            (
                "rejected",
                native_documents::Error::Rejected("private diagnostic"),
            ),
            (
                "io",
                native_documents::Error::Io(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "private diagnostic",
                )),
            ),
            ("conflict", native_documents::Error::Conflict),
        ]
    }

    #[test]
    fn typed_acquisition_refusals_serialize_only_original_scope_and_fixed_code() {
        for (code, error) in domain_refusals() {
            let response = vault_documents_outcome(
                "origin-vault".into(),
                vec!["notes/a.mdx".into(), "modules/B.TsX".into()],
                Err(error),
            )
            .unwrap();
            assert_eq!(
                serde_json::to_value(response).unwrap(),
                serde_json::json!({
                    "status": "refused", "vaultId": "origin-vault",
                    "paths": ["notes/a.mdx", "modules/B.TsX"], "code": code,
                })
            );
        }
        for (code, error) in domain_refusals() {
            let response =
                vault_created_outcome("origin-vault".into(), "notes/Note.MdX".into(), Err(error))
                    .unwrap();
            assert_eq!(
                serde_json::to_value(response).unwrap(),
                serde_json::json!({
                    "status": "refused", "vaultId": "origin-vault", "path": "notes/Note.MdX", "code": code,
                })
            );
        }
    }

    #[test]
    fn uncertainty_and_unknown_or_stale_grants_never_become_confirmed_refusals() {
        for error in [
            native_documents::Error::PublicationUncertain(std::io::Error::other(
                "private diagnostic",
            )),
            native_documents::Error::UnknownGrant,
            native_documents::Error::StaleRevision,
        ] {
            assert!(
                vault_documents_outcome("vault".into(), vec!["a.mdx".into()], Err(error)).is_err()
            );
        }
        for error in [
            native_documents::Error::PublicationUncertain(std::io::Error::other(
                "private diagnostic",
            )),
            native_documents::Error::UnknownGrant,
            native_documents::Error::StaleRevision,
        ] {
            assert!(vault_created_outcome("vault".into(), "a.mdx".into(), Err(error)).is_err());
        }
    }

    fn outcome_document() -> Document {
        Document {
            id: "private-grant".into(),
            revision: "disk-revision".into(),
            name: "Note.MdX".into(),
            logical_path: "notes/Note.MdX".into(),
            display_path: "/display-only/Note.MdX".into(),
            source: "\u{feff}Exact\r\n<Broken".into(),
            durability_warning: true,
        }
    }

    #[test]
    fn acquired_outcomes_preserve_exact_documents_and_durability_warnings() {
        let expected = serde_json::to_value(outcome_document()).unwrap();
        let opened = vault_documents_outcome(
            "origin-vault".into(),
            vec!["notes/Note.MdX".into()],
            Ok(vec![outcome_document()]),
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(opened).unwrap(),
            serde_json::json!({
                "status": "acquired", "vaultId": "origin-vault", "documents": [expected.clone()],
            })
        );
        let created = vault_created_outcome(
            "origin-vault".into(),
            "notes/Note.MdX".into(),
            Ok(outcome_document()),
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(created).unwrap(),
            serde_json::json!({
                "status": "acquired", "vaultId": "origin-vault", "document": expected,
            })
        );
    }

    #[test]
    fn actual_store_missing_open_and_collision_are_scoped_confirmed_refusals() {
        let fixture = VaultFixture::new();
        let (vault, _) = fixture.selected();
        let mut store = Store::default();
        let paths = vec!["missing.mdx".into()];
        let result = store.open_vault(&vault, &paths);
        let missing = vault_documents_outcome("origin-vault".into(), paths, result).unwrap();
        assert_eq!(
            serde_json::to_value(missing).unwrap(),
            serde_json::json!({
                "status": "refused", "vaultId": "origin-vault", "paths": ["missing.mdx"], "code": "io",
            })
        );
        let original = store
            .create_vault(&vault, "note.mdx", "original\r\n")
            .unwrap();
        let result = store.create_vault(&vault, "note.mdx", "must not overwrite");
        let collision =
            vault_created_outcome("origin-vault".into(), "note.mdx".into(), result).unwrap();
        assert_eq!(
            serde_json::to_value(collision).unwrap(),
            serde_json::json!({
                "status": "refused", "vaultId": "origin-vault", "path": "note.mdx", "code": "conflict",
            })
        );
        assert_eq!(
            std::fs::read(fixture.0.join("note.mdx")).unwrap(),
            b"original\r\n"
        );
        store
            .save(&original.id, &original.revision, "still authorized")
            .unwrap();
    }
    #[test]
    fn context_io_keeps_native_operation_exclusion_through_physical_settlement() {
        let fixture = VaultFixture::new();
        let root = fixture.0.join("context");
        let docs = Arc::new(Documents::default());
        let installing = AtomicBool::new(false);
        let operation = Operation::new(docs.clone(), &installing).unwrap();
        let (started, wait_started) = std::sync::mpsc::channel();
        let (finish, wait_finish) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let _operation = operation;
            started.send(()).unwrap();
            wait_finish
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            native_documents::context::write(
                &root,
                native_documents::context::ContextChange::Preferences(Default::default()),
            )
        });
        wait_started
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        assert!(docs.close_must_wait());
        assert!(docs.busy_for_install());
        finish.send(()).unwrap();
        assert_eq!(
            worker.join().unwrap().status,
            native_documents::context::WriteStatus::Saved
        );
        assert!(!docs.close_must_wait());
        assert!(!docs.busy_for_install());
        installing.store(true, Ordering::SeqCst);
        assert!(Operation::new(docs.clone(), &installing).is_err());
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
        // Both real command entrypoints invoke editor() before config resolution.
        assert!(authorize("preview", false).is_err());
        assert!(authorize("editor", true).is_err());
        assert!(authorize("foreign", false).is_err());
        assert!(authorize("editor", false).is_ok());
    }

    #[test]
    fn import_publication_rejects_the_scope_replaced_while_a_selection_was_read() {
        let fixture = VaultFixture::new();
        let original = fixture.0.join("original");
        let replacement = fixture.0.join("replacement");
        std::fs::create_dir(&original).unwrap();
        std::fs::create_dir(&replacement).unwrap();
        let input = fixture.0.join("input.md");
        std::fs::write(&input, b"source").unwrap();

        let docs = Documents::default();
        let activate = |root: &std::path::Path| {
            docs.activate_vault(Some((
                native_documents::Vault::select_authorized(root).unwrap(),
                root.display().to_string(),
            )))
            .unwrap()
            .unwrap()
        };
        let first = activate(&original);
        let authorized = docs.capture_vault(&first.vault_id).unwrap();
        let selected = native_documents::PreparedImport::from_selection(&[input]).unwrap();
        activate(&replacement);
        assert!(matches!(
            publish_current_import(&docs, &authorized, selected),
            VaultImportReply::Refused { .. }
        ));
        assert_eq!(std::fs::read_dir(original).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(replacement).unwrap().count(), 0);
    }

    #[test]
    fn import_payload_grants_no_renderer_path_or_source_authority() {
        for input in [
            serde_json::json!({"paths":["/outside.md"]}),
            serde_json::json!({"vaultId":"vault","paths":["/outside.md"]}),
            serde_json::json!({"vaultId":"vault","destination":"/outside"}),
            serde_json::json!({"vaultId":"vault","source":"# text"}),
            serde_json::json!({"vaultId":"vault","kind":"folder","path":"/outside"}),
            serde_json::json!({"vaultId":"vault","kind":"/outside"}),
        ] {
            assert!(serde_json::from_value::<VaultImportInput>(input).is_err());
        }
        let valid =
            serde_json::from_value::<VaultImportInput>(serde_json::json!({"vaultId":"vault"}))
                .unwrap();
        assert_eq!(valid.vault_id, "vault");
        assert!(matches!(valid.kind, VaultImportKind::Files));
        assert!(Documents::default().capture_vault(&valid.vault_id).is_err());
        let valid = serde_json::from_value::<VaultImportInput>(
            serde_json::json!({"vaultId":"vault","kind":"folder"}),
        )
        .unwrap();
        assert!(matches!(valid.kind, VaultImportKind::Folder));
    }

    #[test]
    fn recent_payloads_accept_only_scoped_relative_path_operations() {
        for input in [
            serde_json::json!({"action":"read","vaultId":"vault","displayPath":"/outside"}),
            serde_json::json!({"action":"add","vaultId":"vault","paths":["a.md"]}),
            serde_json::json!({"action":"add","relativePath":"a.md"}),
            serde_json::json!({"action":"remove","vaultId":"vault","relativePath":null}),
            serde_json::json!({"action":"replace","vaultId":"vault","relativePath":"a.md"}),
        ] {
            assert!(serde_json::from_value::<DesktopRecentsInput>(input).is_err());
        }
        let input =
            serde_json::json!({"action":"remove","vaultId":"vault","relativePath":"nested/a.md"});
        assert!(matches!(
            serde_json::from_value::<DesktopRecentsInput>(input),
            Ok(DesktopRecentsInput::Remove { vault_id, relative_path })
                if vault_id == "vault" && relative_path == "nested/a.md"
        ));
    }

    #[test]
    fn context_payloads_are_closed_and_remember_requires_current_authorized_vault() {
        let display = serde_json::json!({"mode":"source","theme":"dark","showComponentSource":false,"corePlugins":{"math":true,"react":true}});
        for value in [
            serde_json::json!({"action":"preferences","display":display,"path":"/outside"}),
            serde_json::json!({"action":"remember","vaultId":"forged"}),
            serde_json::json!({"action":"remember","vaultId":"forged","relativePath":null,"displayPath":"/outside"}),
        ] {
            assert!(serde_json::from_value::<DesktopContextInput>(value).is_err());
        }
        let docs = Documents::default();
        let remember = |id: &str, path: Option<&str>| DesktopContextInput::Remember {
            vault_id: id.into(),
            relative_path: path.map(str::to_owned),
        };
        assert!(context_change(&docs, remember("forged", None)).is_err());
        let first = VaultFixture::new();
        let info = docs
            .activate_vault(Some(first.selected()))
            .unwrap()
            .unwrap();
        for path in ["../escape.mdx", "/absolute.mdx", ".git/file.mdx", "bad.txt"] {
            assert!(context_change(&docs, remember(&info.vault_id, Some(path))).is_err());
        }
        let hint = match context_change(&docs, remember(&info.vault_id, Some("note.mdx"))).unwrap()
        {
            native_documents::context::ContextChange::Remember(hint)
            | native_documents::context::ContextChange::RememberAuthorized(hint, _) => hint,
            _ => panic!("remember expected"),
        };
        assert_eq!(hint.display_path, info.display_path);
        assert_eq!(hint.relative_path.as_deref(), Some("note.mdx"));
        let second = VaultFixture::new();
        docs.activate_vault(Some(second.selected())).unwrap();
        assert!(context_change(&docs, remember(&info.vault_id, None)).is_err());
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn vault_cancellation_changes_nothing_and_replacement_preserves_captured_scope_and_grants() {
        let first = VaultFixture::new();
        let second = VaultFixture::new();
        std::fs::write(first.0.join("note.mdx"), "first").unwrap();
        std::fs::write(second.0.join("note.mdx"), "second").unwrap();
        let docs = Documents::default();
        assert!(docs.activate_vault(None).unwrap().is_none());
        assert!(docs.capture_vault("forged").is_err());
        let original = docs
            .activate_vault(Some(first.selected()))
            .unwrap()
            .unwrap();
        let captured = docs.capture_vault(&original.vault_id).unwrap();
        let opened = store(&docs)
            .unwrap()
            .open_vault(&captured.vault, &["note.mdx".into()])
            .unwrap()
            .remove(0);
        assert!(docs.activate_vault(None).unwrap().is_none());
        assert!(Arc::ptr_eq(
            &captured,
            &docs.capture_vault(&original.vault_id).unwrap()
        ));
        let replacement = docs
            .activate_vault(Some(second.selected()))
            .unwrap()
            .unwrap();
        assert_ne!(replacement.vault_id, original.vault_id);
        assert!(docs.capture_vault(&original.vault_id).is_err());
        assert!(docs.capture_vault("forged").is_err());
        assert_eq!(
            captured.vault.inventory().unwrap()[0].logical_path,
            "note.mdx"
        );
        let late = store(&docs)
            .unwrap()
            .create_vault(&captured.vault, "late.mdx", "old admitted operation")
            .unwrap();
        assert_eq!(
            std::fs::read(first.0.join("late.mdx")).unwrap(),
            b"old admitted operation"
        );
        assert!(!second.0.join("late.mdx").exists());
        store(&docs)
            .unwrap()
            .save(&opened.id, &opened.revision, "first saved after switch")
            .unwrap();
        assert_eq!(
            std::fs::read(first.0.join("note.mdx")).unwrap(),
            b"first saved after switch"
        );
        assert_eq!(std::fs::read(second.0.join("note.mdx")).unwrap(), b"second");
        store(&docs).unwrap().close(&late.id).unwrap();
    }
    #[test]
    fn captured_vault_operation_guards_survive_async_handoff_and_prevent_close_or_update() {
        let fixture = VaultFixture::new();
        let docs = Arc::new(Documents::default());
        let selected = docs
            .activate_vault(Some(fixture.selected()))
            .unwrap()
            .unwrap();
        let captured = docs.capture_vault(&selected.vault_id).unwrap();
        let operation = Operation::new(docs.clone(), &AtomicBool::new(false)).unwrap();
        let (started, wait_started) = std::sync::mpsc::channel();
        let (finish, wait_finish) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let _operation = operation;
            started.send(()).unwrap();
            wait_finish
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            captured.vault.inventory().unwrap()
        });
        wait_started
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        assert!(docs.close_must_wait());
        assert!(docs.busy_for_install());
        finish.send(()).unwrap();
        assert!(worker.join().unwrap().is_empty());
        assert!(!docs.close_must_wait());
        assert!(!docs.busy_for_install());
    }
    #[test]
    fn negotiated_close_shares_operation_and_dialog_admission() {
        let docs = Arc::new(Documents::default());
        docs.close_gate
            .lock()
            .unwrap()
            .enable(1, "epoch".into(), GuardBusy::default())
            .unwrap();
        let operation = Operation::new(docs.clone(), &AtomicBool::new(false)).unwrap();
        let dialog = Dialog::acquire(&docs).unwrap();
        {
            let mut gate = docs.close_gate.lock().unwrap();
            assert_eq!(
                gate.close(Some("request".into()), GuardBusy::default()),
                GuardDecision::Prevent
            );
            assert!(gate
                .resolve(
                    "epoch",
                    "request",
                    GuardAction::Commit,
                    GuardBusy {
                        operations: docs.operations.load(Ordering::SeqCst),
                        dialog: docs.dialog.load(Ordering::SeqCst),
                        ..GuardBusy::default()
                    }
                )
                .is_err());
        }
        drop(dialog);
        drop(operation);
        docs.close_gate
            .lock()
            .unwrap()
            .resolve(
                "epoch",
                "request",
                GuardAction::Commit,
                GuardBusy::default(),
            )
            .unwrap();
        assert!(Operation::new(docs.clone(), &AtomicBool::new(false)).is_err());
        assert!(Dialog::acquire(&docs).is_err());
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
        assert!(docs.busy_for_install());
    }
    #[test]
    fn installed_update_latch_allows_guarded_close_but_refuses_new_operations() {
        let docs = Arc::new(Documents::default());
        let updates = crate::updates::Updates::default();
        {
            let mut gate = docs.close_gate.lock().unwrap();
            gate.enable(1, "epoch".into(), GuardBusy::default())
                .unwrap();
            gate.close(Some("request".into()), GuardBusy::default());
        }
        // The returned updater future has released busy, keeping only its latch.
        updates.installing.store(true, Ordering::SeqCst);
        assert!(!updates.close_must_wait());
        assert!(Operation::new(docs.clone(), &updates.installing).is_err());
        let busy = GuardBusy {
            installing: crate::editor_close::update_blocks_close(
                updates.installing.load(Ordering::SeqCst),
                updates.close_must_wait(),
                false,
            ),
            ..GuardBusy::default()
        };
        let mut gate = docs.close_gate.lock().unwrap();
        gate.resolve("epoch", "request", GuardAction::Commit, busy)
            .unwrap();
        assert_eq!(gate.close(None, busy), GuardDecision::Permit);
    }
    #[test]
    fn native_operation_and_final_commit_cannot_both_win_admission() {
        for _ in 0..32 {
            let docs = Arc::new(Documents::default());
            {
                let mut gate = docs.close_gate.lock().unwrap();
                gate.enable(1, "epoch".into(), GuardBusy::default())
                    .unwrap();
                gate.close(Some("request".into()), GuardBusy::default());
            }
            let barrier = Arc::new(std::sync::Barrier::new(2));
            let worker_docs = docs.clone();
            let worker_barrier = barrier.clone();
            let worker = std::thread::spawn(move || {
                worker_barrier.wait();
                Operation::new(worker_docs, &AtomicBool::new(false))
            });
            barrier.wait();
            let committed = {
                let mut gate = docs.close_gate.lock().unwrap();
                gate.resolve(
                    "epoch",
                    "request",
                    GuardAction::Commit,
                    GuardBusy {
                        operations: docs.operations.load(Ordering::SeqCst),
                        ..GuardBusy::default()
                    },
                )
                .is_ok()
            };
            let operation = worker.join().unwrap();
            assert_ne!(committed, operation.is_ok());
            drop(operation);
            assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
        }
    }
    #[test]
    fn stopped_guard_retains_native_protection_and_warned_recovery_dialog() {
        let docs = Arc::new(Documents::default());
        {
            let mut gate = docs.close_gate.lock().unwrap();
            gate.enable(1, "epoch".into(), GuardBusy::default())
                .unwrap();
            gate.close(Some("request".into()), GuardBusy::default());
            gate.resolve(
                "epoch",
                "request",
                GuardAction::Commit,
                GuardBusy::default(),
            )
            .unwrap();
        }
        docs.renderer_stopped();
        assert_eq!(
            docs.close_gate.lock().unwrap().phase(),
            GuardPhase::Uncertain
        );
        assert!(docs.busy_for_install());
        assert!(Operation::new(docs.clone(), &AtomicBool::new(false)).is_err());
        let notice = Dialog::acquire(&docs)
            .expect("The existing warned force-quit notice remains available");
        assert_eq!(
            docs.close_gate
                .lock()
                .unwrap()
                .close(None, GuardBusy::default()),
            GuardDecision::Prevent
        );
        drop(notice);
    }
    #[test]
    fn poisoned_native_close_gate_refuses_admission_and_installation() {
        let docs = Arc::new(Documents::default());
        let held = docs.clone();
        assert!(std::thread::spawn(move || {
            let _gate = held.close_gate.lock().unwrap();
            panic!("synthetic poison");
        })
        .join()
        .is_err());
        assert!(docs.busy_for_install());
        assert!(Operation::new(docs.clone(), &AtomicBool::new(false)).is_err());
        assert!(Dialog::acquire(&docs).is_err());
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
    }
    #[test]
    fn install_flag_refuses_new_operations_and_releases_reservation() {
        let docs = Arc::new(Documents::default());
        assert!(!docs.busy_for_install());
        let installing = AtomicBool::new(true);
        assert!(Operation::new(docs.clone(), &installing).is_err());
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
        installing.store(false, Ordering::SeqCst);
        let operation = Operation::new(docs.clone(), &installing).unwrap();
        assert!(docs.busy_for_install());
        drop(operation);
        assert!(!docs.busy_for_install());
        docs.dirty.store(true, Ordering::SeqCst);
        assert!(docs.busy_for_install());
        docs.dirty.store(false, Ordering::SeqCst);
        let dialog = Dialog::acquire(&docs).unwrap();
        assert!(docs.busy_for_install());
        drop(dialog);
        docs.client_busy.store(true, Ordering::SeqCst);
        assert!(docs.busy_for_install());
    }
    #[test]
    fn renderer_failure_invalidates_only_frontend_hints_not_native_operations_or_dirty_state() {
        let docs = Arc::new(Documents::default());
        docs.dirty.store(true, Ordering::SeqCst);
        docs.client_busy.store(true, Ordering::SeqCst);
        assert!(
            docs.close_must_wait(),
            "Healthy frontend work must protect closing"
        );
        let operation = Operation::new(docs.clone(), &AtomicBool::new(false)).unwrap();
        docs.renderer_stopped();
        docs.client_busy.store(true, Ordering::SeqCst); // A queued stale IPC hint.
        assert!(
            docs.close_must_wait(),
            "A live Rust operation still protects closing"
        );
        drop(operation);
        assert!(
            !docs.close_must_wait(),
            "A dead frontend cannot finish its stale work"
        );
        assert!(
            docs.dirty.load(Ordering::SeqCst),
            "Dirty confirmation remains required"
        );
    }
    fn inventory_request(input: serde_json::Value) -> VaultInventoryInput {
        serde_json::from_value(input).unwrap()
    }
    fn inventory_page(
        session: &Arc<VaultSession>,
        input: serde_json::Value,
        now: std::time::Instant,
    ) -> serde_json::Value {
        serde_json::to_value(
            session
                .handle_inventory(inventory_request(input), now)
                .unwrap(),
        )
        .unwrap()
    }
    #[test]
    fn inventory_pages_rotate_cursors_reject_replay_and_retire_idempotently() {
        let fixture = VaultFixture::new();
        for n in 0..700 {
            std::fs::write(fixture.0.join(format!("{n}.md")), "payload").unwrap();
        }
        let docs = Documents::default();
        let info = docs
            .activate_vault(Some(fixture.selected()))
            .unwrap()
            .unwrap();
        let session = docs.capture_vault(&info.vault_id).unwrap();
        let now = std::time::Instant::now();
        let first = inventory_page(
            &session,
            serde_json::json!({"action":"start","vaultId":info.vault_id}),
            now,
        );
        assert_eq!(first["sequence"], 0);
        assert!(first["entries"].as_array().unwrap().len() <= 256);
        let sid = first["sweepId"].as_str().unwrap();
        let cursor = first["nextCursor"].as_str().unwrap();
        let next = inventory_page(
            &session,
            serde_json::json!({"action":"continue","vaultId":info.vault_id,"sweepId":sid,"cursor":cursor}),
            now,
        );
        assert_eq!(next["sequence"], 1);
        assert_ne!(next["nextCursor"], first["nextCursor"]);
        assert!(session.handle_inventory(inventory_request(serde_json::json!({"action":"continue","vaultId":info.vault_id,"sweepId":sid,"cursor":cursor})), now).is_err());
        for _ in 0..2 {
            let retired = inventory_page(
                &session,
                serde_json::json!({"action":"retire","vaultId":info.vault_id,"sweepId":sid}),
                now,
            );
            assert_eq!(
                retired,
                serde_json::json!({"status":"retired","vaultId":info.vault_id,"sweepId":sid})
            );
        }
        assert!(session.inventory.lock().unwrap().active.is_none());
    }
    #[test]
    fn inventory_expiry_checks_current_deadline_and_generation_and_releases_streams() {
        let fixture = VaultFixture::new();
        for n in 0..700 {
            std::fs::write(fixture.0.join(format!("{n}.md")), "x").unwrap();
        }
        let docs = Documents::default();
        let info = docs
            .activate_vault(Some(fixture.selected()))
            .unwrap()
            .unwrap();
        let session = docs.capture_vault(&info.vault_id).unwrap();
        let now = std::time::Instant::now();
        let first = inventory_page(
            &session,
            serde_json::json!({"action":"start","vaultId":info.vault_id}),
            now,
        );
        let sid = first["sweepId"].as_str().unwrap();
        let _next = inventory_page(
            &session,
            serde_json::json!({"action":"continue","vaultId":info.vault_id,"sweepId":sid,"cursor":first["nextCursor"]}),
            now + std::time::Duration::from_secs(10),
        );
        assert!(!session.expire_inventory(sid, now + INVENTORY_IDLE_TTL));
        assert!(session.inventory.lock().unwrap().active.is_some());
        let second = inventory_page(
            &session,
            serde_json::json!({"action":"start","vaultId":info.vault_id}),
            now + std::time::Duration::from_secs(11),
        );
        assert!(!session.expire_inventory(sid, now + std::time::Duration::from_secs(100)));
        assert!(session.inventory.lock().unwrap().active.is_some());
        assert!(session.expire_inventory(
            second["sweepId"].as_str().unwrap(),
            now + std::time::Duration::from_secs(100)
        ));
        let slot = session.inventory.lock().unwrap();
        assert!(slot.active.is_none());
        assert!(slot.timer.is_none());
    }
    #[test]
    fn inventory_input_is_closed_and_replacement_retires_the_old_capture() {
        for bad in [
            serde_json::json!({"action":"start","vaultId":"known","path":"/etc"}),
            serde_json::json!({"action":"continue","vaultId":"known","sweepId":"id"}),
            serde_json::json!({"action":"retire","vaultId":"known","sweepId":"id","cursor":"extra"}),
        ] {
            assert!(serde_json::from_value::<VaultInventoryInput>(bad).is_err());
        }
        let fixture = VaultFixture::new();
        for n in 0..700 {
            std::fs::write(fixture.0.join(format!("{n}.md")), "x").unwrap();
        }
        let replacement = VaultFixture::new();
        let docs = Documents::default();
        let info = docs
            .activate_vault(Some(fixture.selected()))
            .unwrap()
            .unwrap();
        let old = docs.capture_vault(&info.vault_id).unwrap();
        let first = inventory_page(
            &old,
            serde_json::json!({"action":"start","vaultId":info.vault_id}),
            std::time::Instant::now(),
        );
        docs.activate_vault(Some(replacement.selected())).unwrap();
        assert!(old.inventory.lock().unwrap().active.is_none());
        assert!(old.handle_inventory(inventory_request(serde_json::json!({"action":"continue","vaultId":info.vault_id,"sweepId":first["sweepId"],"cursor":first["nextCursor"]})), std::time::Instant::now()).is_err());
    }
    fn inventory_fds(root: &std::path::Path) -> usize {
        std::fs::read_dir("/proc/self/fd")
            .unwrap()
            .filter_map(Result::ok)
            .filter_map(|entry| std::fs::read_link(entry.path()).ok())
            .filter(|path| path.starts_with(root))
            .count()
    }
    #[test]
    fn inventory_real_timer_callback_expires_idle_streams_without_a_next_request() {
        let fixture = VaultFixture::new();
        for n in 0..700 {
            std::fs::write(fixture.0.join(format!("{n}.md")), "x").unwrap();
        }
        let docs = Documents::default();
        let info = docs
            .activate_vault(Some(fixture.selected()))
            .unwrap()
            .unwrap();
        let session = docs.capture_vault(&info.vault_id).unwrap();
        let baseline = inventory_fds(&fixture.0);
        let expired =
            std::time::Instant::now() - INVENTORY_IDLE_TTL - std::time::Duration::from_secs(1);
        let first = inventory_page(
            &session,
            serde_json::json!({"action":"start","vaultId":info.vault_id}),
            expired,
        );
        let sid = first["sweepId"].as_str().unwrap();
        assert!(inventory_fds(&fixture.0) > baseline);
        let context = webkit2gtk::glib::MainContext::new();
        let source = session.inventory_expiry_source(sid, std::time::Duration::ZERO);
        {
            let mut slot = session.inventory.lock().unwrap();
            slot.timer.take().unwrap().1.destroy();
            source.attach(Some(&context));
            slot.timer = Some((sid.to_owned(), source.clone()));
        }
        assert!(context.iteration(false));
        assert!(source.is_destroyed());
        assert!(session.inventory.lock().unwrap().active.is_none());
        assert!(session.inventory.lock().unwrap().timer.is_none());
        assert_eq!(inventory_fds(&fixture.0), baseline);
    }
    #[test]
    fn inventory_terminal_page_releases_streams_and_unknown_cursors_cannot_retire_live_work() {
        let fixture = VaultFixture::new();
        for n in 0..700 {
            std::fs::write(fixture.0.join(format!("{n}.md")), "x").unwrap();
        }
        let docs = Documents::default();
        let info = docs
            .activate_vault(Some(fixture.selected()))
            .unwrap()
            .unwrap();
        let session = docs.capture_vault(&info.vault_id).unwrap();
        let baseline = inventory_fds(&fixture.0);
        let now = std::time::Instant::now();
        let mut page = inventory_page(
            &session,
            serde_json::json!({"action":"start","vaultId":info.vault_id}),
            now,
        );
        let sid = page["sweepId"].as_str().unwrap().to_owned();
        let foreign = "f".repeat(32);
        for bad in [
            serde_json::json!({"action":"continue","vaultId":info.vault_id,"sweepId":sid,"cursor":foreign}),
            serde_json::json!({"action":"retire","vaultId":info.vault_id,"sweepId":foreign}),
            serde_json::json!({"action":"retire","vaultId":"foreign-vault","sweepId":sid}),
        ] {
            assert!(session
                .handle_inventory(inventory_request(bad), now)
                .is_err());
        }
        let timer = session
            .inventory
            .lock()
            .unwrap()
            .timer
            .as_ref()
            .unwrap()
            .1
            .clone();
        let mut count = 1;
        while !page["nextCursor"].is_null() {
            page = inventory_page(
                &session,
                serde_json::json!({"action":"continue","vaultId":info.vault_id,"sweepId":sid,"cursor":page["nextCursor"]}),
                now,
            );
            assert_eq!(page["sequence"], count);
            count += 1;
            assert!(count <= native_documents::MAX_INVENTORY_PAGES);
        }
        assert!(timer.is_destroyed());
        assert_eq!(inventory_fds(&fixture.0), baseline);
        assert!(session.inventory.lock().unwrap().active.is_none());
        assert_eq!(
            inventory_page(
                &session,
                serde_json::json!({"action":"retire","vaultId":info.vault_id,"sweepId":sid}),
                now
            )["status"],
            "retired"
        );
    }
    #[test]
    fn inventory_retirement_requires_no_new_operation_during_close_and_update_exclusion() {
        let fixture = VaultFixture::new();
        for n in 0..700 {
            std::fs::write(fixture.0.join(format!("{n}.md")), "x").unwrap();
        }
        let docs = Arc::new(Documents::default());
        docs.close_gate
            .lock()
            .unwrap()
            .enable(1, "epoch".into(), GuardBusy::default())
            .unwrap();
        let info = docs
            .activate_vault(Some(fixture.selected()))
            .unwrap()
            .unwrap();
        let session = docs.capture_vault(&info.vault_id).unwrap();
        let now = std::time::Instant::now();
        let page = inventory_page(
            &session,
            serde_json::json!({"action":"start","vaultId":info.vault_id}),
            now,
        );
        let installing = AtomicBool::new(true);
        assert!(Operation::new(docs.clone(), &installing).is_err());
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
        let retire = inventory_request(
            serde_json::json!({"action":"retire","vaultId":info.vault_id,"sweepId":page["sweepId"]}),
        );
        assert!(retire.is_retire());
        assert!(matches!(
            session.handle_inventory(retire, now),
            Ok(VaultInventoryReply::Retired { .. })
        ));
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
        {
            let mut gate = docs.close_gate.lock().unwrap();
            gate.close(Some("request".into()), GuardBusy::default());
            gate.resolve(
                "epoch",
                "request",
                GuardAction::Commit,
                GuardBusy::default(),
            )
            .unwrap();
        }
        assert!(Operation::new(docs.clone(), &AtomicBool::new(false)).is_err());
        assert!(matches!(session.handle_inventory(inventory_request(serde_json::json!({"action":"retire","vaultId":info.vault_id,"sweepId":page["sweepId"]})), now), Ok(VaultInventoryReply::Retired { .. })));
        assert_eq!(docs.operations.load(Ordering::SeqCst), 0);
    }
}
