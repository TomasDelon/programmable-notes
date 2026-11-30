//! Read-only checks for existing document bindings. This does not reserve the
//! observed names or authorize a later rename.
use crate::{vault::validate_source_path, Error, Grant, Store, Vault};
use std::{os::unix::fs::MetadataExt, sync::Arc};

impl Grant {
    fn issued_by(&self, vault: &Vault) -> bool {
        self.vault_origin
            .as_ref()
            .is_some_and(|origin| Arc::ptr_eq(origin, &vault.origin))
    }
}

impl Store {
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "relocation publication is gated")
    )]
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
