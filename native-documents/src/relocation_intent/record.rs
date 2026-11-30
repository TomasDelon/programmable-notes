use super::{IntentError, MAX_RECORD_BYTES};
use crate::{
    directory_subject::{self, DirectoryId},
    preparation::{file_identity, FileIdentity},
    snapshots::SourceIdentity,
    vault::validate_source_path,
    Error, Store, Vault,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::os::unix::fs::MetadataExt;

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveEndpoint {
    pub logical_path: String,
    pub(super) parent: DirectoryId,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExpectedFile {
    pub identity: FileIdentity,
    pub contents: SourceIdentity,
    pub mode: u32,
    pub uid: u32,
    pub gid: u32,
}

/// Observation only. Display roots and executable authorizations are never persisted.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveIntent {
    pub schema: u32,
    pub operation_id: String,
    pub(super) root: DirectoryId,
    pub source: MoveEndpoint,
    pub destination: MoveEndpoint,
    pub expected: ExpectedFile,
}

impl MoveIntent {
    pub(super) fn overlaps(&self, other: &MoveIntent) -> bool {
        if self.expected.identity == other.expected.identity {
            return true;
        }
        [&self.source, &self.destination].iter().any(|a| {
            [&other.source, &other.destination].iter().any(|b| {
                (self.root == other.root && a.logical_path == b.logical_path)
                    || (a.parent == b.parent
                        && a.logical_path.rsplit('/').next() == b.logical_path.rsplit('/').next())
            })
        })
    }

    pub(super) fn capture(
        store: &Store,
        vault: &Vault,
        grant_id: &str,
        revision: &str,
        destination: &str,
        operation_id: &str,
    ) -> Result<Self, IntentError> {
        if !valid_id(operation_id) {
            return Err(IntentError::Rejected("Invalid relocation operation ID"));
        }
        store.check_relocation_bindings(vault, grant_id, revision, destination)?;
        let grant = store.grants.get(grant_id).ok_or(Error::UnknownGrant)?;
        let (file, actual) = vault.select_source(&grant.logical_path)?;
        let observed = file.snapshot.as_ref().ok_or(Error::Conflict)?;
        let base = grant.file.snapshot.as_ref().ok_or(Error::Conflict)?;
        // Rename during an existing normal save can change ctime, so validate the
        // revision's content/inode first, then the freshly observed current name.
        if !base.matches(observed) || file.endpoint()? != grant.file.endpoint()? {
            return Err(Error::Conflict.into());
        }
        file.validate_observed_name(observed)?;
        let target = vault.prepare_create(destination)?;
        if target.entry_exists()? {
            return Err(Error::Conflict.into());
        }
        let intent = Self {
            schema: 2,
            operation_id: operation_id.into(),
            root: directory_subject::observe(vault.root_descriptor())?,
            source: MoveEndpoint {
                logical_path: grant.logical_path.clone(),
                parent: directory_subject::observe(file.parent_descriptor())?,
            },
            destination: MoveEndpoint {
                logical_path: destination.into(),
                parent: directory_subject::observe(target.parent_descriptor())?,
            },
            expected: ExpectedFile {
                identity: file_identity(&observed.metadata),
                contents: SourceIdentity::of(&actual),
                mode: observed.metadata.mode() & 0o7777,
                uid: observed.metadata.uid(),
                gid: observed.metadata.gid(),
            },
        };
        intent.validate()?;
        Ok(intent)
    }
    fn validate(&self) -> Result<(), IntentError> {
        validate_source_path(&self.source.logical_path)?;
        validate_source_path(&self.destination.logical_path)?;
        if self.schema != 2
            || !valid_id(&self.operation_id)
            || self.source.logical_path == self.destination.logical_path
            || self.root.file.inode == 0
            || self.source.parent.file.inode == 0
            || self.destination.parent.file.inode == 0
            || self.expected.identity.inode == 0
            || self.source.parent.file.device != self.destination.parent.file.device
            || self.expected.identity.device != self.source.parent.file.device
            || self.expected.mode & !0o7777 != 0
            || !self.expected.contents.valid()
        {
            return Err(IntentError::Rejected("Invalid relocation intent"));
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BoundRecord {
    journal: FileIdentity,
    record: FileIdentity,
    intent: MoveIntent,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    bound: BoundRecord,
    checksum: String,
}

fn checksum(record: &BoundRecord) -> Result<String, IntentError> {
    let mut digest = Sha256::new();
    digest.update(b"programmable-notes:relocation-intent-v2\0");
    digest.update(
        serde_json::to_vec(record)
            .map_err(|_| IntentError::Rejected("Cannot encode relocation intent"))?,
    );
    Ok(digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

pub(super) fn encode(
    intent: &MoveIntent,
    journal: FileIdentity,
    record: FileIdentity,
) -> Result<Vec<u8>, IntentError> {
    let bound = BoundRecord {
        journal,
        record,
        intent: intent.clone(),
    };
    let envelope = Envelope {
        checksum: checksum(&bound)?,
        bound,
    };
    let bytes = serde_json::to_vec(&envelope)
        .map_err(|_| IntentError::Rejected("Cannot encode relocation record"))?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err(IntentError::Rejected("Relocation record exceeds capacity"));
    }
    Ok(bytes)
}
pub(super) fn decode(
    bytes: &[u8],
    operation_id: &str,
    journal: FileIdentity,
    record: FileIdentity,
) -> Result<MoveIntent, IntentError> {
    let envelope: Envelope = serde_json::from_slice(bytes)
        .map_err(|_| IntentError::Rejected("Invalid relocation record"))?;
    let bound = &envelope.bound;
    bound.intent.validate()?;
    if bound.journal != journal
        || bound.record != record
        || bound.intent.operation_id != operation_id
        || envelope.checksum != checksum(bound)?
        || encode(&bound.intent, journal, record)? != bytes
    {
        return Err(IntentError::Rejected(
            "Relocation record identity or checksum changed",
        ));
    }
    Ok(envelope.bound.intent)
}
