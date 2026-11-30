use super::{MoveEndpoint, MoveIntent};
use crate::{
    directory_subject, preparation::file_identity, snapshots::SourceIdentity, Error, Vault,
};
use std::os::unix::fs::MetadataExt;

#[derive(Debug, PartialEq, Eq)]
pub enum EndpointObservation {
    Absent,
    /// Current bytes, metadata and device/inode match the captured file observation.
    /// A match does not identify the writer or exclude an intervening replacement.
    Expected,
    Other(super::ExpectedFile),
    ParentChanged,
    Unavailable,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Inspection {
    Preparing {
        operation_id: String,
    },
    Invalid {
        operation_id: Option<String>,
    },
    OtherVault {
        operation_id: String,
    },
    ArmedUnconfirmed {
        intent: Box<MoveIntent>,
        source: EndpointObservation,
        destination: EndpointObservation,
    },
}

impl MoveEndpoint {
    fn observe(&self, vault: &Vault, intent: &MoveIntent) -> Result<EndpointObservation, Error> {
        let parent = vault.prepare_create(&self.logical_path)?;
        let endpoint = parent.endpoint()?;
        if !self.parent.same_subject(
            &(if intent.grant_binding.is_some() && self.parent.persistent_volume() {
                directory_subject::observe_move(parent.parent_descriptor())
            } else {
                directory_subject::observe(parent.parent_descriptor())
            })?,
        ) {
            return Ok(EndpointObservation::ParentChanged);
        }
        if !parent.entry_exists()? {
            let latest = vault.prepare_create(&self.logical_path)?;
            if latest.endpoint()? == endpoint && !latest.entry_exists()? {
                return Ok(EndpointObservation::Absent);
            }
            return Ok(EndpointObservation::Unavailable);
        }
        let (file, contents) = vault.select_source(&self.logical_path)?;
        let snapshot = file.snapshot.as_ref().ok_or(Error::Conflict)?;
        if file.endpoint()? != endpoint {
            return Ok(EndpointObservation::ParentChanged);
        }
        let latest = vault.prepare_create(&self.logical_path)?;
        if latest.endpoint()? != endpoint {
            return Ok(EndpointObservation::ParentChanged);
        }
        let pinned = latest.pin_observed_name(snapshot)?;
        let same_generation = if let Some(expected) = &intent.source_generation {
            let actual_parent = directory_subject::observe_move(latest.parent_descriptor())?;
            expected.same_subject(&directory_subject::regular(&pinned, &actual_parent)?)
        } else {
            true
        };
        let mut observed = super::ExpectedFile {
            identity: file_identity(&snapshot.metadata),
            contents: SourceIdentity::of(&contents),
            mode: snapshot.metadata.mode() & 0o7777,
            uid: snapshot.metadata.uid(),
            gid: snapshot.metadata.gid(),
        };
        // The parent export handle and UUID identify its current filesystem, even
        // when the kernel assigned a different device number after a remount.
        if self.parent.persistent_volume() && snapshot.metadata.dev() == endpoint.0 {
            observed.identity.device = intent.expected.identity.device;
        }
        Ok(if observed == intent.expected && same_generation {
            EndpointObservation::Expected
        } else {
            EndpointObservation::Other(observed)
        })
    }
}

impl MoveIntent {
    pub(super) fn inspect(self, vault: &Vault) -> Inspection {
        if (if self.grant_binding.is_some() && self.root.persistent_volume() {
            directory_subject::observe_move(vault.root_descriptor())
        } else {
            directory_subject::observe(vault.root_descriptor())
        })
        .ok()
        .is_none_or(|current| !self.root.same_subject(&current))
        {
            return Inspection::OtherVault {
                operation_id: self.operation_id,
            };
        }
        let source = self
            .source
            .observe(vault, &self)
            .unwrap_or(EndpointObservation::Unavailable);
        let destination = self
            .destination
            .observe(vault, &self)
            .unwrap_or(EndpointObservation::Unavailable);
        Inspection::ArmedUnconfirmed {
            intent: Box::new(self),
            source,
            destination,
        }
    }
}
