//! Durable receipts for the existing exclusive, grant-free copy operation. A
//! journal entry is recovery data, never authorization to replay a copy.
use crate::directory_subject as identity;
mod record;
mod storage;
#[cfg(test)]
mod tests;

use crate::{
    preparation::{self, at, file_identity, names, private_file, FileIdentity},
    snapshots::SourceIdentity,
    vault::validate_source_path,
    CopyAction, CopyContents, CopyOutcome, CopyRefusal, Vault, MAX_SOURCE_BYTES,
};
use record::Header;
use serde::Serialize;
use std::{
    fmt,
    fs::File,
    os::fd::AsRawFd,
    path::{Path, PathBuf},
};

const MAX_ATTEMPTS: usize = 32;
const MAX_RECORD: usize = MAX_SOURCE_BYTES + 32 * 1024 + 66;
const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug)]
pub enum JournalError {
    Invalid,
    Capacity,
    Unavailable,
    Io(std::io::Error),
    Storage(preparation::Error),
}
impl fmt::Display for JournalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Invalid => "Copy recovery record or authorization changed",
            Self::Capacity => "Copy recovery storage limit reached",
            Self::Unavailable => "Copy recovery is unavailable",
            Self::Io(_) | Self::Storage(_) => "Private copy recovery I/O failed",
        })
    }
}
impl std::error::Error for JournalError {}
impl From<std::io::Error> for JournalError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}
impl From<preparation::Error> for JournalError {
    fn from(e: preparation::Error) -> Self {
        Self::Storage(e)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingCopy {
    pub attempt_id: String,
    pub path: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveredCopy {
    pub attempt_id: String,
    pub path: String,
    pub contents: CopyContents,
    pub source: String,
}
#[derive(Debug, Clone, PartialEq, Eq)]
enum Basis {
    Published,
    WeakPublication,
    Refused,
    EarlyRefusal(String, String),
    Observed(CopyContents),
}
#[derive(Debug, Clone)]
pub(super) struct Delivered {
    id: String,
    basis: Basis,
    record: Option<Header>,
    retiring: bool,
    retired: bool,
}

pub struct CopyJournal {
    directory: File,
    location: PathBuf,
    writable: bool,
}
impl Drop for CopyJournal {
    fn drop(&mut self) {
        // A subprocess can inherit the open file description until exec.
        // Release ownership when this journal closes.
        let _ = self.directory.unlock();
    }
}
// Consume the live sequence even when a transport/storage fault interrupts
// the call before the existing publication slot is reached. The private lock
// serializes this arm with other journal operations.
struct ConsumeSequence<'a>(&'a std::sync::atomic::AtomicU64, u64);
impl Drop for ConsumeSequence<'_> {
    fn drop(&mut self) {
        self.0
            .fetch_max(self.1, std::sync::atomic::Ordering::SeqCst);
    }
}
struct Entry {
    file: File,
    header: Header,
    source: String,
    refused: bool,
    staged: bool,
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub fn attempt_id(vault_id: &str, operation_id: u64) -> Result<String, JournalError> {
    if !valid_id(vault_id) || operation_id == 0 || operation_id > (1u64 << 53) - 1 {
        return Err(JournalError::Invalid);
    }
    let hash = storage::hash(
        b"pn-copy-attempt-v1\0",
        format!("{vault_id}/{operation_id}").as_bytes(),
    );
    Ok(hash[..32].into())
}
fn rejected() -> CopyOutcome {
    CopyOutcome::Refused {
        code: CopyRefusal::Rejected,
    }
}
impl CopyJournal {
    pub fn open(app_data: &Path) -> Result<Self, JournalError> {
        Self::access(app_data, true)?.ok_or(JournalError::Unavailable)
    }
    pub fn open_readonly(app_data: &Path) -> Result<Option<Self>, JournalError> {
        Self::access(app_data, false)
    }
    fn access(app_data: &Path, create: bool) -> Result<Option<Self>, JournalError> {
        let location = app_data.join("conflict-copies-v1");
        let Some(directory) =
            crate::context::directory(&location, create).map_err(|_| JournalError::Unavailable)?
        else {
            return Ok(None);
        };
        // An independently opened private directory serializes cooperating application instances.
        if unsafe { libc::flock(directory.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(Some(Self {
            directory,
            location,
            writable: create,
        }))
    }
    fn guard(&self) -> Result<FileIdentity, JournalError> {
        let current = crate::context::directory(&self.location, false)
            .map_err(|_| JournalError::Unavailable)?
            .ok_or(JournalError::Unavailable)?;
        let id = file_identity(&self.directory.metadata()?);
        if file_identity(&current.metadata()?) != id {
            return Err(JournalError::Invalid);
        }
        Ok(id)
    }
    fn inventory(&self) -> Result<(Vec<String>, usize), JournalError> {
        self.guard()?;
        let entries = names(&self.directory, MAX_ATTEMPTS * 4)?;
        let mut bytes = 0usize;
        for name in &entries {
            let (id, kind) = name.split_once('.').ok_or(JournalError::Invalid)?;
            if !valid_id(id) || !matches!(kind, "intent" | "intent.part") {
                return Err(JournalError::Invalid);
            }
            let file = at(&self.directory, name, libc::O_PATH, 0)?;
            let m = file.metadata()?;
            private_file(&m, MAX_RECORD)?;
            bytes = bytes
                .checked_add(m.len() as usize)
                .ok_or(JournalError::Capacity)?;
        }
        if bytes > MAX_BYTES {
            return Err(JournalError::Capacity);
        }
        Ok((entries, bytes))
    }
    fn entry(&self, id: &str, files: &[String]) -> Result<Option<Entry>, JournalError> {
        if !valid_id(id) {
            return Err(JournalError::Invalid);
        }
        let mut name = format!("{id}.intent");
        let part = format!("{name}.part");
        let staged = files.contains(&part);
        if staged {
            if files.contains(&name) {
                return Err(JournalError::Invalid);
            }
            name = part;
        }
        if !files.contains(&name) {
            return Ok(None);
        }
        let (file, bytes) = storage::read(&self.directory, &name, MAX_RECORD)?;
        let (header, source) =
            Header::decode(&bytes, id, self.guard()?, file_identity(&file.metadata()?))?;
        let refused = storage::is_refused(&file, &header.refusal(header.file)?)?;
        if staged && refused {
            return Err(JournalError::Invalid);
        }
        Ok(Some(Entry {
            file,
            header,
            source,
            refused,
            staged,
        }))
    }
    fn scope(vault: &Vault) -> Result<identity::DirectoryId, JournalError> {
        identity::observe(vault.root_descriptor()).map_err(|_| JournalError::Unavailable)
    }
    fn remember_preflight(
        vault: &Vault,
        id: &str,
        path: &str,
        source: &str,
    ) -> Result<(), JournalError> {
        Self::deliver(
            vault,
            id,
            None,
            Basis::EarlyRefusal(
                storage::hash(b"copy-path", path.as_bytes()),
                storage::hash(b"copy-source", source.as_bytes()),
            ),
        )
    }
    fn deliver(
        vault: &Vault,
        id: &str,
        record: Option<Header>,
        basis: Basis,
    ) -> Result<(), JournalError> {
        *vault
            .copy_receipt
            .lock()
            .map_err(|_| JournalError::Unavailable)? = Some(Delivered {
            id: id.into(),
            record,
            basis,
            retiring: false,
            retired: false,
        });
        Ok(())
    }
    fn contents(vault: &Vault, entry: &Entry) -> Result<CopyContents, JournalError> {
        if entry.header.root != Self::scope(vault)? {
            return Err(JournalError::Invalid);
        }
        if entry.staged {
            return Ok(CopyContents::NotDispatched);
        }
        if entry.refused {
            return Ok(CopyContents::Refused);
        }
        let Ok(parent) = vault.prepare_create(&entry.header.path) else {
            return Ok(CopyContents::Unavailable);
        };
        if identity::observe(parent.parent_descriptor()).ok().as_ref() != Some(&entry.header.parent)
        {
            return Ok(CopyContents::Unavailable);
        }
        Ok(vault.inspect_copy_contents_bound(
            &entry.header.path,
            &entry.source,
            Some(entry.header.parent.file),
        ))
    }
    pub fn pending(&self, vault: &Vault) -> Result<Vec<PendingCopy>, JournalError> {
        let (files, _) = self.inventory()?;
        if files.is_empty() {
            return Ok(Vec::new());
        }
        let root = Self::scope(vault)?;
        let mut entries = Vec::new();
        for name in &files {
            if let Some(id) = name
                .strip_suffix(".intent")
                .or_else(|| name.strip_suffix(".intent.part"))
            {
                let e = self.entry(id, &files)?.ok_or(JournalError::Invalid)?;
                if e.header.root == root {
                    entries.push(PendingCopy {
                        attempt_id: id.into(),
                        path: e.header.path,
                    });
                }
            }
        }
        if entries.is_empty() && files.len() >= MAX_ATTEMPTS {
            return Err(JournalError::Capacity);
        }
        self.guard()?;
        Ok(entries)
    }
    pub fn publish(
        &mut self,
        vault: &Vault,
        vault_id: &str,
        operation_id: u64,
        path: &str,
        source: &str,
    ) -> Result<CopyOutcome, JournalError> {
        if !self.writable {
            return Err(JournalError::Unavailable);
        }
        let id = attempt_id(vault_id, operation_id)?;
        let (files, bytes) = self.inventory()?;
        if files.iter().any(|name| name.starts_with(&format!("{id}."))) {
            return Ok(CopyOutcome::Uncertain);
        }
        // Never re-arm a retired operation just because its acknowledged journal was compacted.
        if !vault.can_start_copy(operation_id)? {
            return Ok(CopyOutcome::Uncertain);
        }
        let _consume_sequence = ConsumeSequence(&vault.copy_refused_through, operation_id);
        Self::remember_preflight(vault, &id, path, source)?;
        if validate_source_path(path).is_err() || source.len() > MAX_SOURCE_BYTES {
            return Ok(rejected());
        }
        let Ok(root) = Self::scope(vault) else {
            return Ok(rejected());
        };
        if !self.pending(vault)?.is_empty() {
            return Ok(rejected());
        }
        let Ok(target) = vault.prepare_create(path) else {
            return Ok(rejected());
        };
        let Ok(parent) = identity::observe(target.parent_descriptor()) else {
            return Ok(rejected());
        };
        let parent_file = parent.file;
        let name = format!("{id}.intent");
        let mut header = Header {
            schema: 1,
            attempt_id: id.clone(),
            root,
            parent,
            journal: self.guard()?,
            file: FileIdentity {
                device: 0,
                inode: 0,
            },
            path: path.into(),
            source: SourceIdentity::of(source),
        };
        // Reserve bounded header growth for decimal inode numbers plus a refusal receipt.
        if files
            .iter()
            .filter(|n| n.ends_with("intent") || n.ends_with("intent.part"))
            .count()
            >= MAX_ATTEMPTS
            || bytes + header.encode(source)?.len() + 128 > MAX_BYTES
        {
            return Ok(rejected());
        }
        storage::persist(&self.directory, &name, |identity| {
            header.file = identity;
            header.encode(source)
        })?;
        self.guard()?;
        #[cfg(test)]
        tests::interrupt("armed")?;
        // From this point publication is possible. An absent/damaged private
        // store must never turn that possibility into a definite refusal.
        *vault
            .copy_receipt
            .lock()
            .map_err(|_| JournalError::Unavailable)? = None;
        let outcome = vault.conflict_copy_bound(
            operation_id,
            path,
            source,
            CopyAction::Publish,
            Some(parent_file),
        );
        #[cfg(test)]
        tests::interrupt("published")?;
        match outcome {
            CopyOutcome::Created { durability_warning } => Self::deliver(
                vault,
                &id,
                Some(header.clone()),
                if durability_warning {
                    Basis::WeakPublication
                } else {
                    Basis::Published
                },
            )?,
            CopyOutcome::Refused { .. } => {
                let (file, _) = storage::read(&self.directory, &name, MAX_RECORD)?;
                if file_identity(&file.metadata()?) != header.file {
                    return Err(JournalError::Invalid);
                }
                storage::mark_refused(&file, &header.refusal(header.file)?)?;
                Self::deliver(vault, &id, Some(header.clone()), Basis::Refused)?;
            }
            _ => {}
        }
        self.guard()?;
        Ok(outcome)
    }
    pub fn inspect_without_journal(
        vault: &Vault,
        vault_id: &str,
        operation_id: u64,
        path: &str,
        source: &str,
    ) -> Result<CopyOutcome, JournalError> {
        let id = attempt_id(vault_id, operation_id)?;
        {
            let receipt = vault
                .copy_receipt
                .lock()
                .map_err(|_| JournalError::Unavailable)?;
            if let Some(Delivered {
                id: old,
                basis: Basis::EarlyRefusal(p, s),
                ..
            }) = receipt.as_ref()
            {
                if old == &id {
                    if p != &storage::hash(b"copy-path", path.as_bytes())
                        || s != &storage::hash(b"copy-source", source.as_bytes())
                    {
                        return Ok(CopyOutcome::Uncertain);
                    }
                    return Ok(CopyOutcome::Inspected {
                        contents: CopyContents::Refused,
                    });
                }
            }
        }
        let outcome = vault.conflict_copy(operation_id, path, source, CopyAction::Inspect);
        if matches!(
            outcome,
            CopyOutcome::Inspected {
                contents: CopyContents::NotDispatched
            }
        ) {
            Self::deliver(
                vault,
                &id,
                None,
                Basis::Observed(CopyContents::NotDispatched),
            )?;
        }
        Ok(outcome)
    }
    pub fn inspect_live(
        &self,
        vault: &Vault,
        vault_id: &str,
        operation_id: u64,
        path: &str,
        source: &str,
    ) -> Result<CopyOutcome, JournalError> {
        let id = attempt_id(vault_id, operation_id)?;
        let (files, _) = self.inventory()?;
        let Some(entry) = self.entry(&id, &files)? else {
            return Self::inspect_without_journal(vault, vault_id, operation_id, path, source);
        };
        if entry.header.root != Self::scope(vault)?
            || path != entry.header.path
            || source != entry.source
        {
            return Err(JournalError::Invalid);
        }
        // Retire/inspect the old live sequence before consulting its durable evidence.
        vault.conflict_copy(operation_id, path, source, CopyAction::Inspect);
        // Even if the transport failed before reaching the in-memory slot, the
        // durable intent is authoritative evidence only that publication was possible.
        let contents = Self::contents(vault, &entry)?;
        if contents != CopyContents::Unavailable {
            Self::deliver(
                vault,
                &id,
                Some(entry.header.clone()),
                Basis::Observed(contents),
            )?;
        } else {
            *vault
                .copy_receipt
                .lock()
                .map_err(|_| JournalError::Unavailable)? = None;
        }
        Ok(CopyOutcome::Inspected { contents })
    }
    pub fn inspect(&self, vault: &Vault, id: &str) -> Result<RecoveredCopy, JournalError> {
        let (files, _) = self.inventory()?;
        let entry = self.entry(id, &files)?.ok_or(JournalError::Invalid)?;
        let contents = Self::contents(vault, &entry)?;
        if contents != CopyContents::Unavailable {
            Self::deliver(
                vault,
                id,
                Some(entry.header.clone()),
                Basis::Observed(contents),
            )?;
        } else {
            *vault
                .copy_receipt
                .lock()
                .map_err(|_| JournalError::Unavailable)? = None;
        }
        Ok(RecoveredCopy {
            attempt_id: id.into(),
            path: entry.header.path,
            contents,
            source: entry.source,
        })
    }
    pub fn acknowledge(&mut self, vault: &Vault, id: &str) -> Result<(), JournalError> {
        if !self.writable || !valid_id(id) {
            return Err(JournalError::Invalid);
        }
        let mut receipt = vault
            .copy_receipt
            .lock()
            .map_err(|_| JournalError::Unavailable)?;
        let delivered = receipt
            .as_mut()
            .filter(|r| r.id == id)
            .ok_or(JournalError::Invalid)?;
        let (files, _) = self.inventory()?;
        let entry = self.entry(id, &files)?;
        if entry.is_none()
            && (delivered.retired || delivered.retiring || delivered.record.is_none())
        {
            self.directory.sync_all()?;
            delivered.retired = true;
            return Ok(());
        }
        let entry = entry.ok_or(JournalError::Invalid)?;
        if delivered.retired
            || delivered.record.as_ref() != Some(&entry.header)
            || entry.header.root != Self::scope(vault)?
        {
            return Err(JournalError::Invalid);
        }
        // If an interrupted retirement still has a named intent, its observed
        // destination must pass again. Only a missing exact intent is idempotent.
        if let Basis::Observed(expected) = delivered.basis {
            if Self::contents(vault, &entry)? != expected {
                return Err(JournalError::Invalid);
            }
        }
        if matches!(
            delivered.basis,
            Basis::WeakPublication | Basis::Observed(CopyContents::Match)
        ) {
            let target = vault
                .prepare_create(&entry.header.path)
                .map_err(|_| JournalError::Unavailable)?;
            if identity::observe(target.parent_descriptor())? != entry.header.parent {
                return Err(JournalError::Invalid);
            }
            #[cfg(test)]
            tests::interrupt("resync")?;
            target.parent_descriptor().sync_all()?;
            if Self::contents(vault, &entry)? != CopyContents::Match {
                return Err(JournalError::Invalid);
            }
        }
        delivered.retiring = true;
        let name = if entry.staged {
            format!("{id}.intent.part")
        } else {
            format!("{id}.intent")
        };
        storage::retire(&self.directory, &name, &entry.file)?;
        delivered.retired = true;
        self.guard()?;
        Ok(())
    }
}
