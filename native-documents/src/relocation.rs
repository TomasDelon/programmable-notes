//! Read-only checks for existing document bindings. This does not reserve the
//! observed names or authorize a later rename.
use crate::{vault::validate_source_path, Error, Grant, Store, Vault};
use std::{os::unix::fs::MetadataExt, sync::Arc};

impl Grant {
    pub(super) fn issued_by(&self, vault: &Vault) -> bool {
        self.vault_origin
            .as_ref()
            .is_some_and(|origin| Arc::ptr_eq(origin, &vault.origin))
    }
}

impl Store {
    pub(super) fn check_relocation_bindings(
        &self,
        vault: &Vault,
        id: &str,
        expected_revision: &str,
        target_path: &str,
    ) -> Result<(), Error> {
        let grant = self.grants.get(id).ok_or(Error::UnknownGrant)?;
        if grant.revision != expected_revision {
            return Err(Error::StaleRevision);
        }
        if !grant.issued_by(vault) {
            return Err(Error::Rejected("Relocation requires the issuing vault"));
        }
        validate_source_path(target_path)?;
        if target_path == grant.logical_path {
            return Err(Error::Rejected(
                "Relocation requires a distinct destination",
            ));
        }

        // Resolve from the retained vault descriptor, even if its display path has moved.
        let (current_source, _) = vault.select_source(&grant.logical_path)?;
        let source = current_source.endpoint()?;
        let expected = grant.file.snapshot.as_ref().ok_or(Error::Conflict)?;
        if source != grant.file.endpoint()?
            || !current_source
                .snapshot
                .as_ref()
                .is_some_and(|current| expected.matches(current))
        {
            return Err(Error::Conflict);
        }
        let destination = vault.prepare_create(target_path)?;
        let target = destination.endpoint()?;
        if source == target || destination.entry_exists()? {
            return Err(Error::Conflict);
        }

        for (other_id, other) in &self.grants {
            if other_id == id {
                continue;
            }
            let endpoint = other.file.endpoint()?;
            let same_inode = other.file.snapshot.as_ref().is_some_and(|bound| {
                expected.metadata.dev() == bound.metadata.dev()
                    && expected.metadata.ino() == bound.metadata.ino()
            });
            if endpoint == source
                || endpoint == target
                || same_inode
                || (other.issued_by(vault)
                    && (other.logical_path == grant.logical_path
                        || other.logical_path == target_path))
            {
                return Err(Error::Rejected("Another grant overlaps this relocation"));
            }
        }
        Ok(())
    }
}

// Admission is exclusive only while installing or retiring a reservation. Regular
// publications share the read side and never wait for an uncertain move to finish.
use crate::linux::AuthorizedFile;
use std::{
    ffi::{CStr, CString},
    fs::{File, Metadata},
    sync::{RwLock, RwLockReadGuard},
};

struct ReservedMove {
    id: String,
    source: EndpointKey,
    destination: EndpointKey,
    inode: (u64, u64),
    // Storage owns the descriptors so cached inode numbers cannot be reused.
    _held: (AuthorizedFile, AuthorizedFile, File),
}
struct EndpointKey(u64, u64, CString);
impl EndpointKey {
    fn capture((dev, ino, name): Endpoint<'_>) -> Self {
        Self(dev, ino, name.to_owned())
    }
    fn matches(&self, (dev, ino, name): Endpoint<'_>) -> bool {
        (self.0, self.1, self.2.as_c_str()) == (dev, ino, name)
    }
}
static MOVES: RwLock<Vec<ReservedMove>> = RwLock::new(Vec::new());
const BUSY: Error = Error::Rejected("An unresolved relocation protects this file");
const LOCK_ERROR: Error = Error::Rejected("Relocation reservations are unavailable");

type Endpoint<'a> = (u64, u64, &'a CStr);

pub(super) struct PublicationPermits {
    local: RwLockReadGuard<'static, Vec<ReservedMove>>,
    durable: Option<crate::relocation_intent::DurablePermits>,
}

impl PublicationPermits {
    pub(super) fn durable(&self) -> Option<&crate::relocation_intent::DurablePermits> {
        self.durable.as_ref()
    }

    pub(super) fn check_restored_file(
        &self,
        file: &AuthorizedFile,
        reviewed_claims: &[&str],
    ) -> Result<(), Error> {
        let durable = self.durable.as_ref().ok_or(LOCK_ERROR)?;
        let parent = file.parent_descriptor();
        let endpoint = file.endpoint()?;
        let object = file.snapshot.as_ref().map(|snapshot| &snapshot.metadata);
        durable.check_excluding(parent, endpoint, object, reviewed_claims)?;
        check_reserved(&self.local, endpoint, object)
    }

    pub(super) fn check(
        &self,
        parent: &File,
        endpoint: Endpoint<'_>,
        inode: Option<&Metadata>,
    ) -> Result<(), Error> {
        if let Some(durable) = &self.durable {
            durable.check(parent, endpoint, inode)?;
        }
        check_reserved(&self.local, endpoint, inode)
    }
    pub(super) fn check_file(&self, file: &AuthorizedFile) -> Result<(), Error> {
        if self.local.is_empty() && self.durable.is_none() {
            return Ok(());
        }
        self.check(
            file.parent_descriptor(),
            file.endpoint()?,
            file.snapshot.as_ref().map(|s| &s.metadata),
        )
    }
}

fn check_reserved(
    moves: &[ReservedMove],
    endpoint: Endpoint<'_>,
    inode: Option<&Metadata>,
) -> Result<(), Error> {
    for entry in moves {
        if entry.source.matches(endpoint) || entry.destination.matches(endpoint) {
            return Err(BUSY);
        }
        if let Some(current) = inode {
            if (current.dev(), current.ino()) == entry.inode {
                return Err(BUSY);
            }
        }
    }
    Ok(())
}
pub(super) fn publication_permits() -> Result<PublicationPermits, Error> {
    let durable = crate::relocation_intent::read_permit()?;
    Ok(PublicationPermits {
        durable,
        local: MOVES.read().map_err(|_| LOCK_ERROR)?,
    })
}
pub(super) fn permit_endpoint(
    parent: &File,
    endpoint: Endpoint<'_>,
    inode: Option<&Metadata>,
) -> Result<PublicationPermits, Error> {
    let permits = publication_permits()?;
    permits.check(parent, endpoint, inode)?;
    Ok(permits)
}
pub(super) fn permit_file(file: &AuthorizedFile) -> Result<PublicationPermits, Error> {
    let permits = publication_permits()?;
    permits.check_file(file)?;
    Ok(permits)
}

pub(super) fn reviewed_publication_permits(
) -> Result<PublicationPermits, crate::relocation_intent::IntentError> {
    let durable = crate::relocation_intent::reviewed_write_permit()?;
    Ok(PublicationPermits {
        durable: Some(durable),
        local: MOVES.read().map_err(|_| LOCK_ERROR)?,
    })
}

// Losing this token deliberately leaves both names protected for the process
// lifetime. Only the later confirmed-result integration may retire it.
#[cfg_attr(not(test), allow(dead_code, reason = "move publication remains gated"))]
pub(super) struct MoveReservation(String);
#[cfg_attr(not(test), allow(dead_code, reason = "move publication remains gated"))]
impl MoveReservation {
    pub(super) fn release_confirmed(self) -> Result<(), Error> {
        let mut moves = MOVES.write().map_err(|_| LOCK_ERROR)?;
        let index = moves
            .iter()
            .position(|entry| entry.id == self.0)
            .ok_or(LOCK_ERROR)?;
        moves.swap_remove(index);
        Ok(())
    }
}
impl Store {
    #[cfg_attr(not(test), allow(dead_code, reason = "move publication remains gated"))]
    pub(super) fn reserve_relocation(
        &self,
        vault: &Vault,
        id: &str,
        revision: &str,
        target: &str,
    ) -> Result<MoveReservation, Error> {
        self.check_relocation_bindings(vault, id, revision, target)?;
        let grant = self.grants.get(id).ok_or(Error::UnknownGrant)?;
        let (source, _) = vault.select_source(&grant.logical_path)?;
        let destination = vault.prepare_create(target)?;
        let (pinned, snapshot) = source.pin_regular()?;
        let expected = grant.file.snapshot.as_ref().ok_or(Error::Conflict)?;
        if !expected.matches(&snapshot) || source.endpoint()? != grant.file.endpoint()? {
            return Err(Error::Conflict);
        }
        let operation = crate::random_id()?;
        let mut moves = MOVES.write().map_err(|_| LOCK_ERROR)?;
        if moves.len() >= crate::MAX_DOCUMENTS {
            return Err(Error::Rejected("Too many pending relocations"));
        }
        if vault.prepare_create(&grant.logical_path)?.endpoint()? != source.endpoint()?
            || vault.prepare_create(target)?.endpoint()? != destination.endpoint()?
        {
            return Err(Error::Conflict);
        }
        source.validate_observed_name(&snapshot)?;
        if destination.entry_exists()? {
            return Err(Error::Conflict);
        }
        check_reserved(&moves, source.endpoint()?, Some(&snapshot.metadata))?;
        check_reserved(&moves, destination.endpoint()?, None)?;
        moves.push(ReservedMove {
            id: operation.clone(),
            source: EndpointKey::capture(source.endpoint()?),
            destination: EndpointKey::capture(destination.endpoint()?),
            inode: (snapshot.metadata.dev(), snapshot.metadata.ino()),
            _held: (source, destination, pinned),
        });
        Ok(MoveReservation(operation))
    }
}
