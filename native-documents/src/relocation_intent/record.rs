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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum FileMoveKind {
    NoteTrash,
    NoteRestore { slot: String, original_path: String },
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) grant_binding: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) source_generation: Option<DirectoryId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) kind: Option<FileMoveKind>,
}

impl MoveIntent {
    pub(super) fn trash_slot_for(&self, endpoint: &MoveEndpoint) -> Option<(&str, &str)> {
        match self.kind.as_ref() {
            Some(FileMoveKind::NoteTrash)
                if endpoint.logical_path == self.destination.logical_path =>
            {
                Some((&self.operation_id, &self.source.logical_path))
            }
            Some(FileMoveKind::NoteRestore {
                slot,
                original_path,
            }) if endpoint.logical_path == self.source.logical_path => Some((slot, original_path)),
            _ => None,
        }
    }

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
            grant_binding: None,
            source_generation: None,
            kind: None,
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
    pub(super) fn validate(&self) -> Result<(), IntentError> {
        for endpoint in [&self.source, &self.destination] {
            if let Some((id, original)) = self.trash_slot_for(endpoint) {
                if endpoint.logical_path != super::note_trash::private_payload_path(id, original)? {
                    return Err(IntentError::Rejected("Invalid Trash endpoint"));
                }
            } else {
                validate_source_path(&endpoint.logical_path)?;
            }
        }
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
            || self.kind.is_some()
                && (self.grant_binding.is_none() || self.source_generation.is_none())
            || self.grant_binding.as_ref().is_some_and(|binding| {
                binding.len() != 64
                    || !binding
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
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

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActiveCustody {
    directory: DirectoryId,
    entry: DirectoryId,
    intent: MoveIntent,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActiveEnvelope {
    version: u8,
    custody: ActiveCustody,
    checksum: String,
}
fn active_bytes(custody: ActiveCustody) -> Result<Vec<u8>, IntentError> {
    let encoded = serde_json::to_vec(&custody).map_err(|_| IntentError::Incomplete)?;
    let checksum =
        super::coordination::hash(&[b"programmable-notes-active-file-move-v1", &encoded]);
    let bytes = serde_json::to_vec(&ActiveEnvelope {
        version: 1,
        custody,
        checksum,
    })
    .map_err(|_| IntentError::Incomplete)?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err(IntentError::Rejected("File move record exceeds capacity"));
    }
    Ok(bytes)
}
pub(super) fn encode_active(
    intent: &MoveIntent,
    directory: &std::fs::File,
    entry: &std::fs::File,
) -> Result<Vec<u8>, IntentError> {
    let directory = directory_subject::observe_move(directory)?;
    let entry = directory_subject::regular(entry, &directory)?;
    active_bytes(ActiveCustody {
        directory,
        entry,
        intent: intent.clone(),
    })
}
pub(super) fn decode_active(
    bytes: &[u8],
    id: &str,
    directory: &std::fs::File,
    entry: &std::fs::File,
) -> Result<MoveIntent, IntentError> {
    let Ok(envelope) = serde_json::from_slice::<ActiveEnvelope>(bytes) else {
        // Legacy records retain their original exact dev/inode custody rules.
        return decode(
            bytes,
            id,
            file_identity(&directory.metadata()?),
            file_identity(&entry.metadata()?),
        );
    };
    let directory = directory_subject::observe_move(directory)?;
    let entry = directory_subject::regular(entry, &directory)?;
    verify_active(bytes, id, envelope, &directory, &entry)
}
fn verify_active(
    bytes: &[u8],
    id: &str,
    envelope: ActiveEnvelope,
    directory: &DirectoryId,
    entry: &DirectoryId,
) -> Result<MoveIntent, IntentError> {
    let custody = envelope.custody;
    custody.intent.validate()?;
    if envelope.version != 1
        || custody.intent.operation_id != id
        || !directory.persistent_volume()
        || !entry.persistent_volume()
        || !custody.directory.same_subject(directory)
        || !custody.entry.same_subject(entry)
    {
        return Err(IntentError::Rejected(
            "Persistent file move custody changed",
        ));
    }
    let intent = custody.intent.clone();
    if active_bytes(custody)? != bytes {
        return Err(IntentError::Rejected("File move record checksum changed"));
    }
    Ok(intent)
}

#[cfg(test)]
pub(super) fn check_custody_controls(
    dir: &std::fs::File,
    file: &std::fs::File,
    intent: &MoveIntent,
) {
    let bytes = encode_active(intent, dir, file).unwrap();
    let mut parent = directory_subject::observe_move(dir).unwrap();
    let mut entry = directory_subject::regular(file, &parent).unwrap();
    let check = |parent: &DirectoryId, entry: &DirectoryId| {
        verify_active(
            &bytes,
            &intent.operation_id,
            serde_json::from_slice(&bytes).unwrap(),
            parent,
            entry,
        )
    };
    parent.file.device ^= 1;
    entry.file.device ^= 1;
    assert_eq!(check(&parent, &entry).unwrap(), *intent);
    let mut generation = entry.clone();
    generation.handle[0] ^= 1;
    assert!(check(&parent, &generation).is_err());
    let mut value = serde_json::to_value(&parent).unwrap();
    let byte = value["volume"]["Uuid"][0].as_u64().unwrap() ^ 1;
    value["volume"]["Uuid"][0] = serde_json::json!(byte);
    let different: DirectoryId = serde_json::from_value(value).unwrap();
    assert!(check(&different, &entry).is_err());
}
