//! Every editor process initializes the same private namespace before admitting grants.
//! Only fixed names participate in locking. A corrupt payload does not erase its claims.
use super::{folder_claim, record, IntentError, MoveIntent, MAX_OPERATIONS};
use crate::{
    context,
    preparation::{at, file_identity, names, private_directory},
    Error,
};
use sha2::{Digest, Sha256};
use std::{
    ffi::CStr,
    fs::{File, Metadata},
    os::{fd::AsRawFd, unix::fs::MetadataExt},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
};
const UNAVAILABLE: Error = Error::Rejected("File move coordination is unavailable");
struct Namespace {
    path: PathBuf,
    directory: File,
}
static CONFIGURATION_REQUIRED: AtomicBool = AtomicBool::new(false);
static NAMESPACE: OnceLock<Namespace> = OnceLock::new();
pub(super) fn configure(root: &Path) -> Result<(), Error> {
    CONFIGURATION_REQUIRED.store(true, Ordering::SeqCst);
    let path = root.join("file-moves-v1");
    let directory = context::directory(&path, true)
        .map_err(|_| UNAVAILABLE)?
        .ok_or(UNAVAILABLE)?;
    let identity = file_identity(&directory.metadata()?);
    let _ = NAMESPACE.set(Namespace {
        path: path.clone(),
        directory,
    });
    let configured = NAMESPACE.get().ok_or(UNAVAILABLE)?;
    if configured.path != path || file_identity(&configured.directory.metadata()?) != identity {
        return Err(UNAVAILABLE);
    }
    Ok(())
}
pub(super) fn hash(parts: &[&[u8]]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}
fn endpoint(dev: u64, ino: u64, name: &[u8]) -> String {
    hash(&[b"endpoint", &dev.to_be_bytes(), &ino.to_be_bytes(), name])
}
fn inode(dev: u64, ino: u64) -> String {
    hash(&[b"inode", &dev.to_be_bytes(), &ino.to_be_bytes()])
}
// Keep a coarse inode/name discriminator even if an export-handle or UUID
// lookup fails later. It is device-number independent. A possible collision
// blocks only that candidate when stronger identity is unavailable.
fn coarse_endpoint(ino: u64, name: &[u8]) -> String {
    hash(&[b"directory-inode-leaf", &ino.to_be_bytes(), name])[..32].to_owned()
}
fn coarse_inode(ino: u64) -> String {
    hash(&[b"file-inode", &ino.to_be_bytes()])[..32].to_owned()
}
fn combined(coarse: String, stable: String) -> String {
    coarse + &stable[..32]
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Claim {
    pub id: String,
    source: String,
    destination: String,
    inode: String,
    pub phase: String,
}
impl Claim {
    pub fn from_intent(intent: &MoveIntent) -> Self {
        Self::subject_claim(intent, true)
    }
    pub fn numeric(intent: &MoveIntent) -> Self {
        Self::subject_claim(intent, false)
    }
    fn subject_claim(intent: &MoveIntent, stable: bool) -> Self {
        let end = |e: &super::MoveEndpoint| {
            let leaf = e.logical_path.rsplit('/').next().unwrap().as_bytes();
            if stable {
                if let Some(uuid) = e.parent.uuid() {
                    return combined(
                        coarse_endpoint(e.parent.file.inode, leaf),
                        hash(&[
                            b"volume-endpoint",
                            uuid,
                            &e.parent.export_kind().to_be_bytes(),
                            &e.parent.handle,
                            leaf,
                        ]),
                    );
                }
            }
            endpoint(
                e.parent.file.device,
                e.parent.file.inode,
                e.logical_path.rsplit('/').next().unwrap().as_bytes(),
            )
        };
        Self {
            id: intent.operation_id.clone(),
            source: end(&intent.source),
            destination: end(&intent.destination),
            inode: if let Some(uuid) = intent.source.parent.uuid().filter(|_| stable) {
                combined(
                    coarse_inode(intent.expected.identity.inode),
                    hash(&[
                        b"volume-inode",
                        uuid,
                        &intent.expected.identity.inode.to_be_bytes(),
                    ]),
                )
            } else {
                inode(
                    intent.expected.identity.device,
                    intent.expected.identity.inode,
                )
            },
            phase: "held".into(),
        }
    }
    pub fn name(&self) -> String {
        format!(
            "{}.{}.{}.{}.{}",
            self.id, self.source, self.destination, self.inode, self.phase
        )
    }
    fn parse(name: &str) -> Result<Self, Error> {
        let pieces: Vec<_> = name.split('.').collect();
        if pieces.len() != 5
            || !record::valid_id(pieces[0])
            || !pieces[1..4].iter().all(|v| {
                v.len() == 64
                    && v.bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
            || !matches!(pieces[4], "held" | "done" | "refused")
        {
            return Err(UNAVAILABLE);
        }
        Ok(Self {
            id: pieces[0].into(),
            source: pieces[1].into(),
            destination: pieces[2].into(),
            inode: pieces[3].into(),
            phase: pieces[4].into(),
        })
    }
    fn conflicts(&self, ep: &str, object: Option<&str>) -> bool {
        self.phase == "held"
            && (self.source == ep || self.destination == ep || object == Some(&self.inode))
    }
    pub fn overlaps(&self, other: &Self) -> bool {
        self.conflicts(&other.source, Some(&other.inode))
            || self.conflicts(&other.destination, None)
    }
}
pub(crate) struct DurablePermits {
    pub(super) directory: File,
    pub(super) claims: Vec<Claim>,
    pub(super) folders: Vec<folder_claim::FolderClaim>,
}
impl Drop for DurablePermits {
    fn drop(&mut self) {
        let _ = self.directory.unlock();
    }
}
impl DurablePermits {
    pub(super) fn at_capacity(&self) -> bool {
        self.claims.len() + self.folders.len() >= MAX_OPERATIONS
    }

    pub(super) fn folder_move_available(&self, operation: &str) -> bool {
        self.folders.is_empty()
            && self
                .claims
                .iter()
                .all(|claim| claim.phase != "held" && claim.id != operation)
            && !self.at_capacity()
    }
    pub(super) fn folder(&self, id: &str) -> Option<&folder_claim::FolderClaim> {
        self.folders.iter().find(|claim| claim.id() == id)
    }
    pub(super) fn check_folder(&self, parent: &File, name: &CStr) -> Result<(), Error> {
        folder_claim::check(&self.folders, parent, name)
    }
    pub(crate) fn check(
        &self,
        parent: &File,
        endpoint: (u64, u64, &CStr),
        object: Option<&Metadata>,
    ) -> Result<(), Error> {
        self.check_excluding(parent, endpoint, object, &[])
    }
    pub(crate) fn check_excluding(
        &self,
        parent: &File,
        (dev, ino, name): (u64, u64, &CStr),
        object: Option<&Metadata>,
        excluded: &[&str],
    ) -> Result<(), Error> {
        self.check_folder(parent, name)?;
        let mut active = self
            .claims
            .iter()
            .filter(|claim| claim.phase == "held" && !excluded.contains(&claim.id.as_str()))
            .peekable();
        if active.peek().is_none() {
            return Ok(());
        }
        let ep = endpoint(dev, ino, name.to_bytes());
        let numeric = object.map(|m| inode(m.dev(), m.ino()));
        let current = crate::directory_subject::observe_move(parent);
        let stable = match current {
            Ok(dir) => dir.uuid().map(|uuid| {
                let endpoint = combined(
                    coarse_endpoint(ino, name.to_bytes()),
                    hash(&[
                        b"volume-endpoint",
                        uuid,
                        &dir.export_kind().to_be_bytes(),
                        &dir.handle,
                        name.to_bytes(),
                    ]),
                );
                let inode = object.map(|m| {
                    combined(
                        coarse_inode(m.ino()),
                        hash(&[b"volume-inode", uuid, &m.ino().to_be_bytes()]),
                    )
                });
                (endpoint, inode)
            }),
            Err(_) => None,
        };
        let coarse = coarse_endpoint(ino, name.to_bytes());
        let possible_inode = object.map(|m| coarse_inode(m.ino()));
        if active.any(|c| {
            c.conflicts(&ep, numeric.as_deref())
                || (stable.is_none()
                    && c.phase == "held"
                    && (c.source.starts_with(&coarse)
                        || c.destination.starts_with(&coarse)
                        || possible_inode
                            .as_ref()
                            .is_some_and(|prefix| c.inode.starts_with(prefix))))
                || stable
                    .as_ref()
                    .is_some_and(|(ep, inode)| c.conflicts(ep, inode.as_deref()))
        }) {
            return Err(Error::Rejected(
                "An unresolved relocation protects this file",
            ));
        }
        Ok(())
    }
    pub(super) fn find(&self, id: &str) -> Option<&Claim> {
        self.claims.iter().find(|c| c.id == id)
    }
}
fn lock(exclusive: bool) -> Result<Option<DurablePermits>, Error> {
    let Some(ns) = NAMESPACE.get() else {
        return if CONFIGURATION_REQUIRED.load(Ordering::SeqCst) {
            Err(UNAVAILABLE)
        } else {
            Ok(None)
        };
    };
    let directory =
        at(&ns.directory, ".", libc::O_RDONLY | libc::O_DIRECTORY, 0).map_err(|_| UNAVAILABLE)?;
    // Acquire in the same order everywhere: private namespace, then in-process MOVES.
    loop {
        if unsafe {
            libc::flock(
                directory.as_raw_fd(),
                if exclusive {
                    libc::LOCK_EX
                } else {
                    libc::LOCK_SH
                },
            )
        } == 0
        {
            break;
        }
        let error = std::io::Error::last_os_error();
        if error.kind() != std::io::ErrorKind::Interrupted {
            return Err(error.into());
        }
    }
    let current = context::directory(&ns.path, false)
        .map_err(|_| UNAVAILABLE)?
        .ok_or(UNAVAILABLE)?;
    if file_identity(&current.metadata()?) != file_identity(&directory.metadata()?) {
        return Err(UNAVAILABLE);
    }
    private_directory(&directory.metadata()?).map_err(|_| UNAVAILABLE)?;
    let mut claims = vec![];
    let mut folders = vec![];
    let mut ids = std::collections::HashSet::new();
    for name in names(&directory, MAX_OPERATIONS).map_err(|_| UNAVAILABLE)? {
        if name.ends_with(folder_claim::SUFFIX) {
            let claim = folder_claim::FolderClaim::load(&directory, &name)?;
            if !ids.insert(claim.id().to_owned()) {
                return Err(UNAVAILABLE);
            }
            folders.push(claim);
        } else {
            let claim = Claim::parse(&name)?;
            if !ids.insert(claim.id.clone()) {
                return Err(UNAVAILABLE);
            }
            claims.push(claim);
        }
    }
    Ok(Some(DurablePermits {
        directory,
        claims,
        folders,
    }))
}
pub(crate) fn read_permit() -> Result<Option<DurablePermits>, Error> {
    lock(false)
}
pub(crate) fn exclusive() -> Result<DurablePermits, IntentError> {
    lock(true)?.ok_or(IntentError::Rejected(
        "File moves require trusted coordination",
    ))
}
