//! An unresolved folder move protects descendant directory descriptors as well
//! as the two named endpoints. File grants need not know their current path.
use super::{coordination::DurablePermits, record, RelocationIntents, MAX_RECORD_BYTES};
use crate::{
    directory_subject::{mount_id, observe_move, DirectoryId},
    preparation::{at, file_identity},
    vault::validate_folder_path,
    Error, Vault,
};
use serde::{Deserialize, Serialize};
use std::{
    ffi::{CStr, CString},
    fs::File,
    io::{ErrorKind, Write},
    os::fd::AsRawFd,
};
pub(super) const SUFFIX: &str = ".folder-held";
const UNAVAILABLE: Error = Error::Rejected("Folder relocation claims are unavailable");
const HELD: Error = Error::Rejected("An unresolved folder move protects this file");

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Endpoint {
    parent: DirectoryId,
    path: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
enum Observation {
    #[default]
    Missing,
    Destination(DirectoryId),
    Damaged,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FolderClaim {
    schema: u32,
    id: String,
    root: DirectoryId,
    expected: DirectoryId,
    source: Endpoint,
    destination: Endpoint,
    #[serde(skip)]
    observation: Observation,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Custody {
    directory: DirectoryId,
    entry: DirectoryId,
    claim: FolderClaim,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Envelope<T> {
    custody: T,
    checksum: String,
}

fn encode(custody: &Custody) -> Result<Vec<u8>, Error> {
    let json = serde_json::to_vec(custody).map_err(|_| UNAVAILABLE)?;
    let checksum =
        super::coordination::hash(&[b"programmable-notes-active-folder-claim-v1", &json]);
    serde_json::to_vec(&Envelope { custody, checksum }).map_err(|_| UNAVAILABLE)
}

fn seal_observation(initial: &[u8], observed: &DirectoryId) -> Result<Vec<u8>, Error> {
    let json = serde_json::to_vec(observed).map_err(|_| UNAVAILABLE)?;
    let checksum = super::coordination::hash(&[
        b"programmable-notes-folder-placement-observation-v1",
        initial,
        &json,
    ]);
    serde_json::to_vec(&Envelope {
        custody: observed,
        checksum,
    })
    .map_err(|_| UNAVAILABLE)
}

fn decode_observation(initial: &[u8], bytes: &[u8]) -> Result<DirectoryId, Error> {
    let observed: Envelope<DirectoryId> = serde_json::from_slice(bytes).map_err(|_| UNAVAILABLE)?;
    if !observed.custody.persistent_volume()
        || seal_observation(initial, &observed.custody)? != bytes
    {
        return Err(UNAVAILABLE);
    }
    Ok(observed.custody)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Placement {
    Absent,
    Expected,
    Different,
    ParentChanged,
    Unavailable,
}

impl Endpoint {
    fn leaf(&self) -> &str {
        self.path
            .rsplit('/')
            .next()
            .expect("Validated folder endpoint")
    }

    fn observe(&self, vault: &Vault, expected: &DirectoryId) -> Result<Placement, Error> {
        let (parent, leaf) = vault.resolve_folder_parent(&self.path)?;
        if !persistent_subject(&parent)?.same_subject(&self.parent) {
            return Ok(Placement::ParentChanged);
        }
        match at(&parent, leaf, libc::O_RDONLY | libc::O_DIRECTORY, 0) {
            Ok(folder) => {
                let found = persistent_subject(&folder)?;
                Ok(if found.same_subject(expected) {
                    Placement::Expected
                } else {
                    Placement::Different
                })
            }
            Err(crate::preparation::Error::Io(error)) if error.kind() == ErrorKind::NotFound => {
                Ok(Placement::Absent)
            }
            Err(crate::preparation::Error::Io(error))
                if matches!(error.raw_os_error(), Some(libc::ENOTDIR | libc::ELOOP)) =>
            {
                Ok(Placement::Different)
            }
            Err(_) => Err(UNAVAILABLE),
        }
    }

    fn inspect(&self, vault: &Vault, expected: &DirectoryId) -> Placement {
        let first = self.observe(vault, expected);
        match (first, self.observe(vault, expected)) {
            (Ok(a), Ok(b)) if a == b => a,
            _ => Placement::Unavailable,
        }
    }
}

fn persistent_subject(directory: &File) -> Result<DirectoryId, Error> {
    let subject = observe_move(directory).map_err(|_| UNAVAILABLE)?;
    if !subject.persistent_volume() {
        return Err(UNAVAILABLE);
    }
    Ok(subject)
}

fn check_mounts(source: &File, folder: &File, destination: &File) -> Result<(), Error> {
    let mount = mount_id(source, libc::STATX_MNT_ID)?;
    let device = file_identity(&source.metadata()?).device;
    for candidate in [folder, destination] {
        if mount_id(candidate, libc::STATX_MNT_ID)? != mount
            || file_identity(&candidate.metadata()?).device != device
        {
            return Err(UNAVAILABLE);
        }
    }
    Ok(())
}

impl FolderClaim {
    pub(super) fn load(directory: &File, name: &str) -> Result<Self, Error> {
        let id = name.strip_suffix(SUFFIX).ok_or(UNAVAILABLE)?;
        if !record::valid_id(id) {
            return Err(UNAVAILABLE);
        }
        let reader = RelocationIntents {
            directory: directory.try_clone()?,
        };
        let (bytes, record) = reader.read_private_record(name).map_err(|_| UNAVAILABLE)?;
        let mut frames = bytes.splitn(2, |byte| *byte == b'\n');
        let initial = frames.next().ok_or(UNAVAILABLE)?;
        let envelope: Envelope<Custody> =
            serde_json::from_slice(initial).map_err(|_| UNAVAILABLE)?;
        let current = observe_move(directory).map_err(|_| UNAVAILABLE)?;
        let entry =
            crate::directory_subject::regular(&record, &current).map_err(|_| UNAVAILABLE)?;
        if !current.same_subject(&envelope.custody.directory)
            || !entry.same_subject(&envelope.custody.entry)
            || encode(&envelope.custody)? != initial
        {
            return Err(UNAVAILABLE);
        }
        let mut claim = envelope.custody.claim;
        claim.validate(id)?;
        claim.observation = frames.next().map_or(Observation::Missing, |sealed| {
            decode_observation(initial, sealed)
                .map_or(Observation::Damaged, Observation::Destination)
        });
        Ok(claim)
    }

    fn validate(&self, id: &str) -> Result<(), Error> {
        let sound = |endpoint: &Endpoint| {
            endpoint.parent.persistent_volume()
                && validate_folder_path(&endpoint.path).is_ok()
                && endpoint.leaf().len() <= 255
        };
        if self.schema != 1
            || self.id != id
            || !record::valid_id(id)
            || !self.root.persistent_volume()
            || !self.expected.persistent_volume()
            || !sound(&self.source)
            || !sound(&self.destination)
            || self.source.path == self.destination.path
            || under(&self.destination.path, &self.source.path)
            || self.source.parent.same_subject(&self.destination.parent)
                && self.source.leaf() == self.destination.leaf()
        {
            return Err(UNAVAILABLE);
        }
        Ok(())
    }

    fn capture(vault: &Vault, source: &str, destination: &str, id: &str) -> Result<Self, Error> {
        let (source_parent, source_name) = vault.resolve_folder_parent(source)?;
        let (destination_parent, _) = vault.resolve_folder_parent(destination)?;
        let expected = at(
            &source_parent,
            source_name,
            libc::O_RDONLY | libc::O_DIRECTORY,
            0,
        )
        .map_err(|_| UNAVAILABLE)?;
        check_mounts(&source_parent, &expected, &destination_parent)?;
        let claim = Self {
            schema: 1,
            id: id.into(),
            root: observe_move(vault.root_descriptor()).map_err(|_| UNAVAILABLE)?,
            expected: observe_move(&expected).map_err(|_| UNAVAILABLE)?,
            source: Endpoint {
                parent: observe_move(&source_parent).map_err(|_| UNAVAILABLE)?,
                path: source.into(),
            },
            destination: Endpoint {
                parent: observe_move(&destination_parent).map_err(|_| UNAVAILABLE)?,
                path: destination.into(),
            },
            observation: Observation::Missing,
        };
        claim.validate(id)?;
        if claim.inspect(vault)? != (Placement::Expected, Placement::Absent) {
            return Err(UNAVAILABLE);
        }
        Ok(claim)
    }

    fn bound_bytes(self, directory: &File, file: &File) -> Result<Vec<u8>, Error> {
        let directory = observe_move(directory).map_err(|_| UNAVAILABLE)?;
        let entry = crate::directory_subject::regular(file, &directory).map_err(|_| UNAVAILABLE)?;
        encode(&Custody {
            directory,
            entry,
            claim: self,
        })
    }

    pub(super) fn inspect(&self, vault: &Vault) -> Result<(Placement, Placement), Error> {
        let authorized = observe_move(vault.root_descriptor()).map_err(|_| UNAVAILABLE)?;
        if !self.root.same_subject(&authorized) {
            return Err(UNAVAILABLE);
        }
        Ok((
            self.source.inspect(vault, &self.expected),
            self.destination.inspect(vault, &self.expected),
        ))
    }
    pub(super) fn id(&self) -> &str {
        &self.id
    }
}

pub(super) fn under(path: &str, ancestor: &str) -> bool {
    path.strip_prefix(ancestor)
        .is_some_and(|tail| tail.starts_with('/'))
}

/// Bounded observation from an already-held descriptor, independent of the
/// original logical path. No ancestor or named entry becomes write authority.
pub(super) fn check(claims: &[FolderClaim], parent: &File, leaf: &CStr) -> Result<(), Error> {
    if claims.is_empty() {
        return Ok(());
    }
    if claims
        .iter()
        .any(|claim| claim.observation == Observation::Damaged)
    {
        // The intact base remains available for read-only inspection. A
        // damaged observation cannot establish which other tree was affected.
        return Err(UNAVAILABLE);
    }
    let mut directory = parent.try_clone()?;
    let mut child = None;
    for _ in 0..128 {
        let identity = file_identity(&directory.metadata()?);
        let matches = |expected: &DirectoryId| -> Result<bool, Error> {
            if expected.file.inode != identity.inode {
                return Ok(false);
            }
            Ok(expected.same_subject(&persistent_subject(&directory)?))
        };
        for claim in claims {
            if matches(&claim.expected)? {
                return Err(HELD);
            }
            if let Observation::Destination(observed) = &claim.observation {
                if matches(observed)? {
                    return Err(HELD);
                }
            }
            for endpoint in [&claim.source, &claim.destination] {
                if !matches(&endpoint.parent)? {
                    continue;
                }
                if let Some(descendant) = &child {
                    match at(&directory, endpoint.leaf(), libc::O_PATH, 0) {
                        Ok(named) if file_identity(&named.metadata()?) == *descendant => {
                            return Err(HELD)
                        }
                        Ok(_) => {}
                        Err(crate::preparation::Error::Io(error))
                            if error.kind() == ErrorKind::NotFound => {}
                        Err(_) => return Err(UNAVAILABLE),
                    }
                } else if endpoint.leaf().as_bytes() == leaf.to_bytes() {
                    return Err(HELD);
                }
            }
        }
        let above =
            at(&directory, "..", libc::O_RDONLY | libc::O_DIRECTORY, 0).map_err(|_| UNAVAILABLE)?;
        if identity == file_identity(&above.metadata()?) {
            return Ok(());
        }
        child = Some(identity);
        directory = above;
    }
    Err(UNAVAILABLE)
}

/// Observe the placed names for an uncertain move under fresh vault authority.
pub fn inspect_vault_folder_claim(
    vault: &Vault,
    id: &str,
) -> Result<(Placement, Placement), Error> {
    if !record::valid_id(id) {
        return Err(UNAVAILABLE);
    }
    let permit = super::coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    permit.folder(id).ok_or(UNAVAILABLE)?.inspect(vault)
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingFolderMove {
    pub operation_id: String,
    pub source_path: String,
    pub destination_path: String,
    pub source: Placement,
    pub destination: Placement,
    pub damaged_observation: bool,
}

/// Enumerate retained claims scoped to an authorized vault after restart.
/// The observations describe placement only and never acknowledge an attempt.
pub fn pending_vault_folder_moves(vault: &Vault) -> Result<Vec<PendingFolderMove>, Error> {
    let permit = super::coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    let root = persistent_subject(vault.root_descriptor())?;
    permit
        .folders
        .iter()
        .filter(|claim| claim.root.same_subject(&root))
        .map(|claim| {
            let (source, destination) = claim.inspect(vault)?;
            Ok(PendingFolderMove {
                operation_id: claim.id.clone(),
                source_path: claim.source.path.clone(),
                destination_path: claim.destination.path.clone(),
                source,
                destination,
                damaged_observation: claim.observation == Observation::Damaged,
            })
        })
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FolderMoveOutcome {
    /// Placement and directory sync were observed. The claim still covers the
    /// subtree until the separate editor adoption and acknowledgement complete.
    Placed,
    Refused,
    /// Publication was attempted and the claim must remain for inspection.
    Uncertain,
}

/// Native filesystem transition only. The caller must retire overlapping
/// editing sessions or hold their exact adoption reservations before dispatch.
pub fn place_vault_folder(
    vault: &Vault,
    source: &str,
    destination: &str,
    id: &str,
) -> FolderMoveOutcome {
    match admit(vault, source, destination, id) {
        Ok((permit, claim)) => place(&permit, vault, &claim),
        Err(outcome) => outcome,
    }
}

pub(super) fn admit(
    vault: &Vault,
    source: &str,
    destination: &str,
    id: &str,
) -> Result<(DurablePermits, FolderClaim), FolderMoveOutcome> {
    use FolderMoveOutcome::{Refused, Uncertain};
    if !record::valid_id(id) {
        return Err(Refused);
    }
    let permit = match super::coordination::exclusive() {
        Ok(permit) => permit,
        Err(super::IntentError::Rejected("File moves require trusted coordination")) => {
            return Err(Refused)
        }
        Err(_) => return Err(Uncertain),
    };
    if permit.folder(id).is_some() {
        return Err(Uncertain);
    }
    if !permit.folder_move_available(id) {
        return Err(Refused);
    }
    let claim = FolderClaim::capture(vault, source, destination, id).map_err(|_| Refused)?;
    Ok((permit, claim))
}

pub(super) fn place(
    permit: &DurablePermits,
    vault: &Vault,
    claim: &FolderClaim,
) -> FolderMoveOutcome {
    use FolderMoveOutcome::{Placed, Refused, Uncertain};
    let (source, destination, id) = (&claim.source.path, &claim.destination.path, claim.id());
    let Ok(mut entry) = at(
        &permit.directory,
        ".",
        libc::O_TMPFILE | libc::O_RDWR,
        0o600,
    ) else {
        return Refused;
    };
    let Ok(bytes) = claim.clone().bound_bytes(&permit.directory, &entry) else {
        return Refused;
    };
    if entry.write_all(&bytes).is_err() || entry.sync_all().is_err() {
        return Refused;
    }
    let pinned =
        CString::new(format!("/proc/self/fd/{}", entry.as_raw_fd())).expect("Numeric descriptor");
    let name = format!("{id}{SUFFIX}");
    let target = CString::new(name.as_str()).expect("Validated record name");
    if unsafe {
        libc::linkat(
            libc::AT_FDCWD,
            pinned.as_ptr(),
            permit.directory.as_raw_fd(),
            target.as_ptr(),
            libc::AT_SYMLINK_FOLLOW,
        )
    } < 0
    {
        return match at(&permit.directory, &name, libc::O_PATH, 0) {
            Err(crate::preparation::Error::Io(error))
                if error.kind() == ErrorKind::NotFound && permit.directory.sync_all().is_ok() =>
            {
                Refused
            }
            _ => Uncertain,
        };
    }
    if permit.directory.sync_all().is_err()
        || !FolderClaim::load(&permit.directory, &name).is_ok_and(|record| record == *claim)
    {
        return Uncertain;
    }
    let mut dispatch = || -> Result<(), Error> {
        let (from, old_leaf) = vault.resolve_folder_parent(source)?;
        let (to, new_leaf) = vault.resolve_folder_parent(destination)?;
        let pinned =
            at(&from, old_leaf, libc::O_RDONLY | libc::O_DIRECTORY, 0).map_err(|_| UNAVAILABLE)?;
        check_mounts(&from, &pinned, &to)?;
        if !claim.source.parent.same_subject(&observe_move(&from)?)
            || !claim.destination.parent.same_subject(&observe_move(&to)?)
            || !claim.expected.same_subject(&observe_move(&pinned)?)
            || claim.inspect(vault)? != (Placement::Expected, Placement::Absent)
        {
            return Err(UNAVAILABLE);
        }
        let old_leaf = CString::new(old_leaf).map_err(|_| UNAVAILABLE)?;
        let target_leaf = CString::new(new_leaf).map_err(|_| UNAVAILABLE)?;
        #[cfg(test)]
        super::folder_claim_tests::before_rename();
        if unsafe {
            libc::renameat2(
                from.as_raw_fd(),
                old_leaf.as_ptr(),
                to.as_raw_fd(),
                target_leaf.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        } < 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        #[cfg(test)]
        super::folder_claim_tests::after_rename();
        let placed =
            at(&to, new_leaf, libc::O_RDONLY | libc::O_DIRECTORY, 0).map_err(|_| UNAVAILABLE)?;
        let placed = persistent_subject(&placed)?;
        // Keep the first record intact. The observation follows an already
        // witnessed destination object if another process renames it later.
        // It describes the observed object, not which process placed it.
        let observation = seal_observation(&bytes, &placed)?;
        if bytes.len() + 1 + observation.len() > MAX_RECORD_BYTES {
            return Err(UNAVAILABLE);
        }
        entry.write_all(b"\n")?;
        entry.write_all(&observation)?;
        entry.sync_all()?;
        let loaded = FolderClaim::load(&permit.directory, &name)?;
        if loaded.observation != Observation::Destination(placed.clone()) {
            return Err(UNAVAILABLE);
        }
        from.sync_all().and(to.sync_all())?;
        if !claim.expected.same_subject(&placed)
            || claim.inspect(vault)? != (Placement::Absent, Placement::Expected)
        {
            return Err(UNAVAILABLE);
        }
        Ok(())
    };
    if dispatch().is_ok() {
        Placed
    } else {
        Uncertain
    }
}
