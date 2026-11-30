use super::{identity::DirectoryId, storage::hash, valid_id, JournalError};
use crate::{preparation::FileIdentity, snapshots::SourceIdentity, vault::validate_source_path};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Header {
    pub schema: u32,
    pub attempt_id: String,
    pub root: DirectoryId,
    pub parent: DirectoryId,
    pub journal: FileIdentity,
    pub file: FileIdentity,
    pub path: String,
    pub source: SourceIdentity,
}
impl Header {
    pub fn encode(&self, source: &str) -> Result<Vec<u8>, JournalError> {
        let mut header = serde_json::to_vec(self).map_err(|_| JournalError::Invalid)?;
        let checksum = hash(b"pn-copy-intent-v1\0", &header);
        header.push(b'\n');
        header.extend(checksum.bytes());
        header.push(b'\n');
        header.extend(source.as_bytes());
        Ok(header)
    }
    pub fn decode(
        bytes: &[u8],
        attempt_id: &str,
        journal: FileIdentity,
        file: FileIdentity,
    ) -> Result<(Self, String), JournalError> {
        let mut parts = bytes.splitn(3, |byte| *byte == b'\n');
        let raw = parts.next().ok_or(JournalError::Invalid)?;
        let checksum = parts.next().ok_or(JournalError::Invalid)?;
        if raw.len() > 32 * 1024 || hash(b"pn-copy-intent-v1\0", raw).as_bytes() != checksum {
            return Err(JournalError::Invalid);
        }
        let source = std::str::from_utf8(parts.next().ok_or(JournalError::Invalid)?)
            .map_err(|_| JournalError::Invalid)?;
        let header: Self = serde_json::from_slice(raw).map_err(|_| JournalError::Invalid)?;
        if header.schema != 1
            || header.attempt_id != attempt_id
            || !valid_id(attempt_id)
            || header.journal != journal
            || header.file != file
            || header.root.file.inode == 0
            || header.parent.file.inode == 0
            || validate_source_path(&header.path).is_err()
            || !header.source.valid()
            || header.source != SourceIdentity::of(source)
            || header.encode(source)? != bytes
        {
            return Err(JournalError::Invalid);
        }
        Ok((header, source.into()))
    }
    pub fn refusal(&self, receipt: FileIdentity) -> Result<Vec<u8>, JournalError> {
        let identity = serde_json::to_vec(&(self, receipt)).map_err(|_| JournalError::Invalid)?;
        Ok(hash(b"pn-copy-definitive-refusal-v1\0", &identity).into_bytes())
    }
}
