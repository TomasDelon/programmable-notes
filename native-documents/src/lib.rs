//! Native-dialog-authorized file grants. Never expose these path-taking methods as IPC.
use serde::Serialize;
use std::{
    fmt,
    path::{Path, PathBuf},
};
const SOURCE_EXTENSIONS: [&str; 6] = ["mdx", "md", "tsx", "ts", "jsx", "js"];
pub(crate) fn supported_source_extension(extension: &str) -> bool {
    SOURCE_EXTENSIONS
        .iter()
        .any(|allowed| extension.eq_ignore_ascii_case(allowed))
}
/// Picker spellings only; original selected paths and names are never folded.
pub fn source_extension_variants() -> Vec<String> {
    SOURCE_EXTENSIONS
        .iter()
        .flat_map(|extension| {
            (0..(1usize << extension.len())).map(move |mask| {
                extension
                    .bytes()
                    .enumerate()
                    .map(|(index, byte)| {
                        char::from(if mask & (1 << index) == 0 {
                            byte
                        } else {
                            byte.to_ascii_uppercase()
                        })
                    })
                    .collect()
            })
        })
        .collect()
}
pub const MAX_SOURCE_BYTES: usize = 500_000;
pub const MAX_DOCUMENTS: usize = 32;
pub const MAX_TOTAL_BYTES: usize = 8 * 1024 * 1024;
#[derive(Debug)]
pub enum Error {
    Rejected(&'static str),
    Io(std::io::Error),
    /// A filesystem publication was attempted; failure does not establish non-publication.
    /// Reconcile the target before retrying, even though no mutation was acknowledged.
    PublicationUncertain(std::io::Error),
    UnknownGrant,
    StaleRevision,
    Conflict,
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Rejected(message) => write!(f, "{message}"),
            Self::Io(e) => write!(f, "File operation failed: {e}"),
            Self::PublicationUncertain(_) => write!(
                f,
                "File publication outcome is uncertain; reconcile before retrying"
            ),
            Self::UnknownGrant => write!(f, "Unknown document authorization"),
            Self::StaleRevision => write!(f, "Stale document revision; reopen before saving"),
            Self::Conflict => write!(
                f,
                "File changed on disk; reopen or Save As to preserve both versions"
            ),
        }
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub id: String,
    pub revision: String,
    pub name: String,
    pub logical_path: String,
    pub display_path: String,
    pub source: String,
    pub durability_warning: bool,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub revision: String,
    pub durable: bool,
}

/// Observed metadata only: neither a source snapshot nor a document write grant.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryEntry {
    pub logical_path: String,
    #[serde(flatten)]
    pub kind: InventoryEntryKind,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum InventoryEntryKind {
    File { bytes: u64 },
    Directory,
}

/// Acknowledged directory publication, not a child capability or current-path snapshot.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedDirectory {
    pub logical_path: String,
    pub durability_warning: bool,
}

#[cfg(target_os = "linux")]
pub mod context;
#[cfg(target_os = "linux")]
pub mod copy_journal;
mod copy_types;
#[cfg(target_os = "linux")]
mod directory_subject;
#[cfg(target_os = "linux")]
pub mod draft;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
mod relocation;
#[cfg(target_os = "linux")]
pub mod relocation_intent;
#[cfg(target_os = "linux")]
pub use relocation_intent::{
    acknowledge_pending_vault_file_move, configure_file_moves, inspect_pending_vault_file_move,
    pending_vault_file_moves, FileMoveOutcome, PendingFileMove,
};
#[cfg(all(test, target_os = "linux"))]
mod relocation_tests;
#[cfg(target_os = "linux")]
mod vault;
#[cfg(target_os = "linux")]
mod vault_content;
#[cfg(target_os = "linux")]
pub use vault_content::{VaultSourceBatch, VaultSourceEntry};
#[cfg(target_os = "linux")]
mod vault_copy;
pub use copy_types::{CopyAction, CopyContents, CopyOutcome, CopyRefusal};
#[cfg(target_os = "linux")]
use linux::AuthorizedFile;
use std::collections::HashMap;
#[cfg(target_os = "linux")]
pub use vault::{
    prepare_attachments, ImportStatus, ImportedFolder, ImportedSource, InventoryPage,
    InventorySweep, PreparedAttachment, PreparedFolderImport, PreparedImport, Vault,
    VaultAttachment, INVENTORY_PAGE_WORK, MAX_INVENTORY_PAGES,
};
fn random_id() -> Result<String, Error> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)
        .map_err(|_| Error::Rejected("Secure authorization entropy unavailable"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
/// Mint an opaque native vault-session token; this alone conveys no filesystem authority.
/// The trusted host must bind it to an OS-authorized Vault and enforce caller authorization.
pub fn new_vault_session_token() -> Result<String, Error> {
    random_id()
}
#[cfg(target_os = "linux")]
struct Grant {
    move_watermark: String,
    vault_origin: Option<std::sync::Arc<()>>,
    file: AuthorizedFile,
    revision: String,
    size: usize,
    logical_path: String,
    observations: Vec<ObservedRevision>,
    watch: Option<(String, SourceWatch)>,
}
#[cfg(target_os = "linux")]
pub struct PendingSave {
    file: AuthorizedFile,
}
#[cfg(target_os = "linux")]
impl PendingSave {
    pub fn exists(&self) -> bool {
        self.file.snapshot.is_some()
    }
}
#[derive(Default)]
pub struct Store {
    #[cfg(target_os = "linux")]
    grants: HashMap<String, Grant>,
    #[cfg(target_os = "linux")]
    move_deliveries: HashMap<String, relocation_intent::LiveDelivery>,
    #[cfg(target_os = "linux")]
    move_leases: HashMap<String, relocation_intent::LiveMoveLease>,
}
#[cfg(target_os = "linux")]
impl Store {
    fn capacity(&self, additional: usize, bytes: usize, replacing: usize) -> Result<(), Error> {
        if self.grants.len() + additional > MAX_DOCUMENTS
            || self
                .grants
                .values()
                .map(|g| g.size)
                .sum::<usize>()
                .saturating_sub(replacing)
                + bytes
                > MAX_TOTAL_BYTES
        {
            return Err(Error::Rejected(
                "Document workspace limit exceeded; close unused files",
            ));
        }
        Ok(())
    }
    pub fn open(&mut self, paths: &[PathBuf]) -> Result<Vec<Document>, Error> {
        self.capacity(paths.len(), 0, 0)?;
        let mut prepared = Vec::new();
        let mut bytes = 0;
        for path in paths {
            let (file, source) = AuthorizedFile::select(path, false)?;
            bytes += source.len();
            self.capacity(paths.len(), bytes, 0)?;
            prepared.push((random_id()?, random_id()?, file, source));
        }
        let mut common = prepared
            .first()
            .and_then(|(_, _, f, _)| f.path.parent())
            .map(Path::to_path_buf);
        for (_, _, file, _) in &prepared {
            while common
                .as_ref()
                .is_some_and(|root| !file.path.starts_with(root))
            {
                common = common.and_then(|p| p.parent().map(Path::to_path_buf));
            }
        }
        self.publish(prepared, common.as_deref().unwrap_or(Path::new("/")), None)
    }
    /// Only native-dialog-selected roots may reach this method; never expose a path IPC.
    pub fn open_folder(&mut self, root: &Path) -> Result<Vec<Document>, Error> {
        let selected = vault::collect(root)?;
        self.capacity(
            selected.len(),
            selected.iter().map(|(_, source)| source.len()).sum(),
            0,
        )?;
        let prepared = selected
            .into_iter()
            .map(|(file, source)| Ok((random_id()?, random_id()?, file, source)))
            .collect::<Result<Vec<_>, Error>>()?;
        self.publish(prepared, root, None)
    }
    /// Trusted-host relative selection from an existing vault capability; never a path IPC.
    /// Validate the entire batch before I/O and publish all grants only after every read succeeds.
    pub fn open_vault(&mut self, vault: &Vault, paths: &[String]) -> Result<Vec<Document>, Error> {
        vault::validate_source_paths(paths)?;
        self.capacity(paths.len(), 0, 0)?;
        let mut prepared = Vec::new();
        let mut bytes = 0;
        for path in paths {
            let (file, source) = vault.select_source(path)?;
            bytes += source.len();
            self.capacity(paths.len(), bytes, 0)?;
            prepared.push((random_id()?, random_id()?, file, source));
        }
        self.publish(prepared, vault.display_root(), Some(vault))
    }

    /// Authorization for editor-owned attachment operations on a loaded note.
    pub fn authorize_vault_note(&self, vault: &Vault, id: &str) -> Result<(), Error> {
        let grant = self.grants.get(id).ok_or(Error::UnknownGrant)?;
        let note = Path::new(&grant.logical_path)
            .extension()
            .and_then(std::ffi::OsStr::to_str)
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("mdx"));
        if !note
            || !grant
                .vault_origin
                .as_ref()
                .is_some_and(|origin| std::sync::Arc::ptr_eq(origin, &vault.origin))
        {
            return Err(Error::UnknownGrant);
        }
        let _permit = relocation::permit_file(&grant.file)?;
        Ok(())
    }
    fn publish(
        &mut self,
        prepared: Vec<(String, String, AuthorizedFile, String)>,
        root: &Path,
        vault: Option<&Vault>,
    ) -> Result<Vec<Document>, Error> {
        let mut documents = Vec::new();
        let mut grants = Vec::new();
        let permits = relocation::publication_permits()?;
        for (id, revision, file, source) in prepared {
            permits.check_file(&file)?;
            let name = file
                .path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            let logical_path = file
                .path
                .strip_prefix(root)
                .unwrap()
                .to_str()
                .ok_or(Error::Rejected("Selected file names must be UTF-8"))?
                .to_string();
            let d = Document {
                id: id.clone(),
                revision: revision.clone(),
                name,
                logical_path,
                display_path: file.path.to_string_lossy().into_owned(),
                source,
                durability_warning: false,
            };
            grants.push((
                id,
                Grant {
                    move_watermark: String::new(),
                    vault_origin: vault.map(|v| v.origin.clone()),
                    size: d.source.len(),
                    logical_path: d.logical_path.clone(),
                    file,
                    revision,
                    observations: Vec::new(),
                    watch: None,
                },
            ));
            documents.push(d);
        }
        self.grants.extend(grants);
        Ok(documents)
    }
    pub fn save(&mut self, id: &str, revision: &str, source: &str) -> Result<Saved, Error> {
        if source.len() > MAX_SOURCE_BYTES {
            return Err(Error::Rejected("File exceeds 500 KB limit"));
        }
        let old = self.grants.get(id).ok_or(Error::UnknownGrant)?;
        // An existing grant can only publish a replacement. A Conflict on this
        // path certifies an observed refusal before the rename.
        if old.file.snapshot.is_none() {
            return Err(Error::StaleRevision);
        }
        let observed = if old.revision == revision {
            None
        } else {
            Some(
                old.observations
                    .iter()
                    .find(|entry| entry.revision == revision)
                    .ok_or(Error::StaleRevision)?
                    .snapshot
                    .clone(),
            )
        };
        self.capacity(0, source.len(), old.size)?;
        let next = random_id()?;
        let grant = self.grants.get_mut(id).unwrap();
        let durable = match observed {
            Some(snapshot) => grant.file.write_observed(source, &snapshot)?,
            None => grant.file.write(source)?,
        };
        grant.observations.clear();
        grant.size = source.len();
        grant.revision = next.clone();
        Ok(Saved {
            revision: next,
            durable,
        })
    }
    pub fn prepare_save_as(&self, path: &Path) -> Result<PendingSave, Error> {
        self.capacity(1, 0, 0)?;
        let (file, _) = AuthorizedFile::select(path, true)?;
        let _permit = relocation::permit_file(&file)?;
        Ok(PendingSave { file })
    }
    pub fn commit_save_as(
        &mut self,
        pending: PendingSave,
        source: &str,
    ) -> Result<Document, Error> {
        self.commit_authorized(pending.file, source, None)
    }

    /// Create only: an existing/racing destination is never replaced or read.
    pub fn create_vault(
        &mut self,
        vault: &Vault,
        path: &str,
        source: &str,
    ) -> Result<Document, Error> {
        vault::validate_source_path(path)?;
        if source.len() > MAX_SOURCE_BYTES {
            return Err(Error::Rejected("File exceeds 500 KB limit"));
        }
        self.capacity(1, source.len(), 0)?;
        let file = vault.prepare_create(path)?;
        self.commit_authorized(file, source, Some((vault, path)))
    }

    fn commit_authorized(
        &mut self,
        mut file: AuthorizedFile,
        source: &str,
        vault_path: Option<(&Vault, &str)>,
    ) -> Result<Document, Error> {
        if source.len() > MAX_SOURCE_BYTES {
            return Err(Error::Rejected("File exceeds 500 KB limit"));
        }
        self.capacity(1, source.len(), 0)?;
        let id = random_id()?;
        let revision = random_id()?;
        let name = file
            .path
            .file_name()
            .unwrap()
            .to_str()
            .ok_or(Error::Rejected("Selected file name must be UTF-8"))?
            .to_string();
        let durable = file.write(source)?;
        let d = Document {
            id: id.clone(),
            revision: revision.clone(),
            logical_path: vault_path
                .map_or(name.as_str(), |(_, path)| path)
                .to_owned(),
            display_path: file.path.to_string_lossy().into_owned(),
            name,
            source: source.into(),
            durability_warning: !durable,
        };
        self.grants.insert(
            id,
            Grant {
                move_watermark: String::new(),
                vault_origin: vault_path.map(|(vault, _)| vault.origin.clone()),
                file,
                revision,
                size: source.len(),
                logical_path: d.logical_path.clone(),
                observations: Vec::new(),
                watch: None,
            },
        );
        Ok(d)
    }
    pub fn save_as(&mut self, path: &Path, source: &str) -> Result<Document, Error> {
        let pending = self.prepare_save_as(path)?;
        if pending.exists() {
            return Err(Error::Rejected(
                "Existing Save As target requires explicit replacement confirmation",
            ));
        }
        self.commit_save_as(pending, source)
    }
    pub fn reopen(&mut self, id: &str, revision: &str) -> Result<Document, Error> {
        let grant = self.grants.get(id).ok_or(Error::UnknownGrant)?;
        if grant.revision != revision {
            return Err(Error::StaleRevision);
        }
        let permits = relocation::permit_file(&grant.file)?;
        let (snapshot, source) = grant.file.reread()?;
        permits.check(
            grant.file.parent_descriptor(),
            grant.file.endpoint()?,
            Some(&snapshot.metadata),
        )?;
        self.capacity(0, source.len(), grant.size)?;
        let next = random_id()?;
        let grant = self.grants.get_mut(id).unwrap();
        grant.file.snapshot = Some(snapshot);
        grant.observations.clear();
        grant.size = source.len();
        grant.revision = next.clone();
        Ok(Document {
            id: id.into(),
            revision: next,
            name: grant
                .file
                .path
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .into(),
            logical_path: grant.logical_path.clone(),
            display_path: grant.file.path.to_string_lossy().into_owned(),
            source,
            durability_warning: false,
        })
    }
    pub fn close(&mut self, id: &str) -> Result<(), Error> {
        self.move_deliveries.remove(id);
        self.move_leases.remove(id);
        self.grants
            .remove(id)
            .map(|_| ())
            .ok_or(Error::UnknownGrant)
    }
}
#[cfg(not(target_os = "linux"))]
impl Store {
    pub fn open(&mut self, _: &[PathBuf]) -> Result<Vec<Document>, Error> {
        Err(Error::Rejected(
            "Native document persistence currently requires Linux",
        ))
    }
    pub fn save(&mut self, _: &str, _: &str, _: &str) -> Result<Saved, Error> {
        Err(Error::Rejected(
            "Native document persistence currently requires Linux",
        ))
    }
    pub fn close(&mut self, _: &str) -> Result<(), Error> {
        Err(Error::UnknownGrant)
    }
}

#[cfg(target_os = "linux")]
pub mod preparation;

#[cfg(target_os = "linux")]
pub mod snapshots;

/// Checked, read-only current source. The baseline grant remains unchanged.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Observation {
    Unchanged {
        revision: String,
    },
    Changed {
        baseline_revision: String,
        revision: String,
        source: String,
    },
    Unavailable {
        reason: ObservationIssue,
    },
}
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ObservationIssue {
    Missing,
    Permission,
    Invalid,
    Unstable,
    Retired,
    Unreadable,
}
impl Observation {
    pub fn unavailable(error: &Error) -> Self {
        let reason = match error {
            Error::UnknownGrant | Error::StaleRevision => ObservationIssue::Retired,
            Error::Conflict => ObservationIssue::Unstable,
            Error::Rejected(_) => ObservationIssue::Invalid,
            Error::Io(error) if error.kind() == std::io::ErrorKind::NotFound => {
                ObservationIssue::Missing
            }
            Error::Io(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                ObservationIssue::Permission
            }
            _ => ObservationIssue::Unreadable,
        };
        Self::Unavailable { reason }
    }
}

#[cfg(test)]
mod observation_issue_tests {
    use super::*;
    #[test]
    fn issue_codes_are_closed_and_never_serialize_native_error_contents() {
        for (error, expected) in [
            (Error::UnknownGrant, "retired"),
            (Error::StaleRevision, "retired"),
            (Error::Conflict, "unstable"),
            (Error::Rejected("private-source-sentinel"), "invalid"),
            (Error::Io(std::io::ErrorKind::NotFound.into()), "missing"),
            (
                Error::Io(std::io::ErrorKind::PermissionDenied.into()),
                "permission",
            ),
            (
                Error::Io(std::io::Error::other("private-source-sentinel")),
                "unreadable",
            ),
        ] {
            assert_eq!(
                serde_json::to_value(Observation::unavailable(&error)).unwrap(),
                serde_json::json!({"status":"unavailable", "reason":expected})
            );
        }
    }
}
#[cfg(target_os = "linux")]
impl Store {
    pub fn observe(&mut self, id: &str, revision: &str) -> Result<Observation, Error> {
        let grant = self.grants.get(id).ok_or(Error::UnknownGrant)?;
        let permits = relocation::permit_file(&grant.file)?;
        let expected = if grant.revision == revision {
            grant.file.snapshot.as_ref().ok_or(Error::StaleRevision)?
        } else {
            &grant
                .observations
                .iter()
                .find(|entry| entry.revision == revision)
                .ok_or(Error::StaleRevision)?
                .snapshot
        };
        let (snapshot, source) = grant.file.observe()?;
        permits.check(
            grant.file.parent_descriptor(),
            grant.file.endpoint()?,
            Some(&snapshot.metadata),
        )?;
        if expected.matches(&snapshot) {
            return Ok(Observation::Unchanged {
                revision: revision.into(),
            });
        }
        let candidate = grant
            .observations
            .iter()
            .find(|entry| entry.snapshot.matches(&snapshot))
            .map(|entry| entry.revision.clone())
            .map(Ok)
            .unwrap_or_else(random_id)?;
        let grant = self.grants.get_mut(id).unwrap();
        // Keep only the requested observation baseline and newest candidate.
        // Tokens contain metadata/digest, never another full retained source.
        grant
            .observations
            .retain(|entry| entry.revision == revision && entry.revision != candidate);
        grant.observations.push(ObservedRevision {
            revision: candidate.clone(),
            snapshot,
        });
        debug_assert!(grant.observations.len() <= 2);
        Ok(Observation::Changed {
            baseline_revision: revision.into(),
            revision: candidate,
            source,
        })
    }
}

#[cfg(target_os = "linux")]
struct ObservedRevision {
    revision: String,
    snapshot: linux::Snapshot,
}

#[cfg(target_os = "linux")]
mod watch;
#[cfg(target_os = "linux")]
use watch::SourceWatch;
#[cfg(target_os = "linux")]
impl Store {
    pub fn watch(&mut self, id: &str, revision: &str) -> Result<String, Error> {
        let grant = self.grants.get_mut(id).ok_or(Error::UnknownGrant)?;
        if grant.revision != revision
            && !grant
                .observations
                .iter()
                .any(|entry| entry.revision == revision)
        {
            return Err(Error::StaleRevision);
        }
        if let Some((token, _)) = &grant.watch {
            return Ok(token.clone());
        }
        let watch = grant.file.watch()?;
        let token = random_id()?;
        grant.watch = Some((token.clone(), watch));
        Ok(token)
    }
    /// Nonblocking and bounded: IPC polling never occupies the source store while waiting.
    pub fn poll_watch(&mut self, id: &str, watch: &str) -> Result<bool, Error> {
        let grant = self.grants.get_mut(id).ok_or(Error::UnknownGrant)?;
        let (_, entry) = grant
            .watch
            .as_mut()
            .filter(|(token, _)| token == watch)
            .ok_or(Error::Rejected("Unknown document observation"))?;
        entry.poll_hint(0)
    }
    pub fn unwatch(&mut self, id: &str, watch: &str) -> Result<(), Error> {
        let grant = self.grants.get_mut(id).ok_or(Error::UnknownGrant)?;
        if !grant
            .watch
            .as_ref()
            .is_some_and(|(token, _)| token == watch)
        {
            return Err(Error::Rejected("Unknown document observation"));
        }
        grant.watch = None;
        Ok(())
    }
}
