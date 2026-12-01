//! Immutable captured inputs, with capacity reserved for completing partial sets.
//! No record grants authority to reopen or overwrite an original document.
use super::*;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReconciliationInput {
    pub set_id: String,
    pub name: String,
    pub base: String,
    pub local: String,
    pub external: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceIdentity {
    pub sha256: String,
    pub source_bytes: usize,
}
impl SourceIdentity {
    pub(crate) fn of(source: &str) -> Self {
        Self {
            sha256: hex(&Sha256::digest(source.as_bytes())),
            source_bytes: source.len(),
        }
    }
    pub(crate) fn valid(&self) -> bool {
        valid_hex(&self.sha256, 64) && self.source_bytes <= crate::MAX_SOURCE_BYTES
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReconciliationManifest {
    pub set_id: String,
    pub name: String,
    pub created_at_ms: u64,
    pub base: SourceIdentity,
    pub local: SourceIdentity,
    pub external: SourceIdentity,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReconciliationRole {
    Base,
    Local,
    External,
}
const ROLES: [ReconciliationRole; 3] = [
    ReconciliationRole::Local,
    ReconciliationRole::Base,
    ReconciliationRole::External,
];
impl ReconciliationRole {
    fn label(self) -> &'static str {
        match self {
            Self::Base => "base",
            Self::Local => "local",
            Self::External => "external",
        }
    }
    fn identity(self, manifest: &ReconciliationManifest) -> &SourceIdentity {
        match self {
            Self::Base => &manifest.base,
            Self::Local => &manifest.local,
            Self::External => &manifest.external,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReconciliationMetadata {
    pub manifest: ReconciliationManifest,
    pub role: ReconciliationRole,
}
pub(super) fn deserialize_extension<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<ReconciliationMetadata>, D::Error> {
    // Absence is legacy schema1. A present null must not normalize back to an
    // absent field and reuse a legacy record's digest.
    ReconciliationMetadata::deserialize(deserializer).map(Some)
}
fn lineage(set_id: &str, role: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(b"programmable-notes:reconciliation-v1\0");
    hash.update(set_id.as_bytes());
    hash.update([0]);
    hash.update(role.as_bytes());
    hex(&hash.finalize())[..32].into()
}
fn metadata(manifest: &ReconciliationManifest, role: ReconciliationRole) -> Metadata {
    Metadata {
        schema: 2,
        document_id: lineage(&manifest.set_id, role.label()),
        name: manifest.name.clone(),
        baseline: Some(manifest.base.sha256.clone()),
        parent: None,
        generation: 1,
        created_at_ms: manifest.created_at_ms,
        source_bytes: role.identity(manifest).source_bytes,
        reconciliation: Some(ReconciliationMetadata {
            manifest: manifest.clone(),
            role,
        }),
    }
}
pub(super) fn valid_metadata(m: &Metadata) -> bool {
    match (m.schema, &m.reconciliation) {
        (1, None) => true,
        (2, Some(r)) => {
            let manifest = &r.manifest;
            valid_hex(&manifest.set_id, 32)
                && valid_name(&manifest.name)
                && manifest.base.valid()
                && manifest.local.valid()
                && manifest.external.valid()
                && *m == metadata(manifest, r.role)
        }
        _ => false,
    }
}
pub(super) fn valid_source(m: &Metadata, source: &str) -> bool {
    m.reconciliation
        .as_ref()
        .is_none_or(|r| SourceIdentity::of(source) == *r.role.identity(&r.manifest))
}
fn manifests(inventory: &Inventory) -> BTreeMap<&str, &ReconciliationManifest> {
    inventory
        .snapshots
        .iter()
        .filter_map(|s| s.metadata.reconciliation.as_ref())
        .map(|r| (r.manifest.set_id.as_str(), &r.manifest))
        .collect()
}
pub(super) fn protected(inventory: &Inventory, document_id: &str) -> bool {
    manifests(inventory).values().any(|m| {
        ROLES
            .iter()
            .any(|r| lineage(&m.set_id, r.label()) == document_id)
            || lineage(&m.set_id, "resolution") == document_id
    })
}
pub(super) fn validate_inventory(inventory: &mut Inventory) {
    let groups = manifests(inventory);
    let mut errors = Vec::new();
    for snapshot in &inventory.snapshots {
        match &snapshot.metadata.reconciliation {
            Some(r) if groups.get(r.manifest.set_id.as_str()).copied() != Some(&r.manifest) => {
                errors.push(RecordError {
                    file: snapshot.file.clone(),
                    message: "Inconsistent reconciliation manifests".into(),
                });
            }
            None if protected(inventory, &snapshot.metadata.document_id) => {
                errors.push(RecordError {
                    file: snapshot.file.clone(),
                    message: "Reconciliation lineage collision".into(),
                });
            }
            _ => {}
        }
    }
    inventory.errors.extend(errors);
}
fn encoded_size(m: &Metadata) -> Result<usize, String> {
    let header = serde_json::to_vec(&Header {
        metadata: m.clone(),
        digest: "0".repeat(64),
    })
    .map_err(|e| e.to_string())?;
    if header.len() > 2048 {
        return Err("Reconciliation metadata exceeds header limit".into());
    }
    Ok(MAGIC.len() + header.len() + 1 + m.source_bytes)
}
/// Count actual records elsewhere; reserve only missing roles and a full-size
/// historical resolution record. Reservation is reconstructed after restart.
pub(super) fn reserved(inventory: &Inventory) -> Result<(usize, usize), String> {
    let mut records = 0;
    let mut bytes = 0;
    for manifest in manifests(inventory).values() {
        records += 1;
        bytes += MAX_RECORD_BYTES;
        for role in ROLES {
            let m = metadata(manifest, role);
            if !inventory
                .snapshots
                .iter()
                .any(|s| s.metadata.document_id == m.document_id)
            {
                records += 1;
                bytes += encoded_size(&m)?;
            }
        }
    }
    Ok((records, bytes))
}

impl Recovery {
    /// Holds the existing exclusive store lock across preflight and every role.
    /// Publication failure preserves all already-published roles for exact retry.
    pub fn retain_reconciliation(
        &mut self,
        input: ReconciliationInput,
    ) -> Result<Vec<Written>, String> {
        let writable = self._lock.as_ref().is_some_and(|lock| {
            let flags = unsafe { libc::fcntl(lock.as_raw_fd(), libc::F_GETFL) };
            flags >= 0 && flags & libc::O_ACCMODE == libc::O_RDWR
        });
        if !writable {
            return Err("Reconciliation retention requires a writable recovery handle".into());
        }
        if !valid_hex(&input.set_id, 32)
            || !valid_name(&input.name)
            || [&input.base, &input.local, &input.external]
                .iter()
                .any(|s| s.len() > crate::MAX_SOURCE_BYTES)
        {
            return Err("Invalid reconciliation inputs".into());
        }
        let inventory = self.list()?;
        if inventory.capacity_exceeded || !inventory.errors.is_empty() {
            return Err("Recovery inventory is full, damaged or ambiguous".into());
        }
        let groups = manifests(&inventory);
        let prior = groups.get(input.set_id.as_str()).copied();
        let manifest = ReconciliationManifest {
            set_id: input.set_id,
            name: input.name,
            created_at_ms: match prior {
                Some(m) => m.created_at_ms,
                None => SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|e| e.to_string())?
                    .as_millis()
                    .try_into()
                    .map_err(|_| "Invalid clock")?,
            },
            base: SourceIdentity::of(&input.base),
            local: SourceIdentity::of(&input.local),
            external: SourceIdentity::of(&input.external),
        };
        if prior.is_some_and(|m| *m != manifest) {
            return Err("Reconciliation identity already binds different inputs".into());
        }
        let mut planned = Vec::new();
        for (role, source) in ROLES
            .into_iter()
            .zip([input.local, input.base, input.external])
        {
            let m = metadata(&manifest, role);
            let id = digest(&m, &source)?;
            let file = file_name(&m, &id);
            let existing = inventory
                .snapshots
                .iter()
                .find(|s| s.metadata.document_id == m.document_id);
            if let Some(snapshot) = existing {
                if snapshot.metadata != m || snapshot.file != file || self.restore(&file)? != source
                {
                    return Err("Reconciliation role identity collision".into());
                }
            }
            let mut bytes = MAGIC.to_vec();
            bytes.extend(
                serde_json::to_vec(&Header {
                    metadata: m.clone(),
                    digest: id.clone(),
                })
                .map_err(|e| e.to_string())?,
            );
            bytes.push(b'\n');
            bytes.extend(source.as_bytes());
            if bytes.len() != encoded_size(&m)? || bytes.len() > MAX_RECORD_BYTES {
                return Err("Reconciliation record exceeds size limit".into());
            }
            planned.push((
                Snapshot {
                    file,
                    id,
                    metadata: m,
                },
                source,
                bytes,
                existing.is_some(),
            ));
        }
        if prior.is_none()
            && inventory
                .snapshots
                .iter()
                .any(|s| s.metadata.document_id == lineage(&manifest.set_id, "resolution"))
        {
            return Err("Reconciliation terminal lineage collision".into());
        }
        let used = inventory
            .snapshots
            .iter()
            .try_fold(0usize, |sum, snapshot| {
                self.at(&snapshot.file, libc::O_RDONLY | libc::O_NONBLOCK, 0)?
                    .metadata()
                    .map(|m| sum + m.len() as usize)
                    .map_err(|e| e.to_string())
            })?;
        let (mut count, mut bytes) = reserved(&inventory)?;
        if prior.is_none() {
            count += 4;
            bytes += MAX_RECORD_BYTES
                + planned
                    .iter()
                    .map(|(_, _, bytes, _)| bytes.len())
                    .sum::<usize>();
        }
        if inventory.snapshots.len() + count > MAX_RECORDS || used + bytes > MAX_BYTES {
            return Err("Recovery lacks space for complete reconciliation and resolution".into());
        }
        let mut written = Vec::new();
        for (snapshot, source, bytes, exists) in planned {
            if !exists {
                self.publish_reconciliation_record(&snapshot.file, &bytes)?;
            }
            // Existing publication does not establish durability. Re-sync the
            // inode and directory, then independently decode/read back exact bytes.
            let sync = self
                .at(&snapshot.file, libc::O_RDONLY | libc::O_NONBLOCK, 0)?
                .sync_all()
                .and_then(|_| self.directory.sync_all());
            let (actual, actual_source) = self.record(&snapshot.file)?;
            if actual.metadata != snapshot.metadata
                || actual.id != snapshot.id
                || actual_source != source
            {
                return Err("Reconciliation readback mismatch".into());
            }
            let durable = sync.is_ok();
            written.push(Written {
                snapshot,
                durable,
                warning: sync
                    .err()
                    .map(|e| format!("Reconciliation durability uncertain: {e}")),
            });
            if !durable {
                break;
            }
        }
        Ok(written)
    }
    fn publish_reconciliation_record(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let temporary = format!(
            ".pending-{}",
            crate::random_id().map_err(|e| e.to_string())?
        );
        let mut output = self.at(
            &temporary,
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
            0o600,
        )?;
        output.write_all(bytes).map_err(|e| e.to_string())?;
        output.sync_all().map_err(|e| e.to_string())?;
        let from = CString::new(temporary).unwrap();
        let to = CString::new(name).unwrap();
        io(unsafe {
            libc::renameat2(
                self.directory.as_raw_fd(),
                from.as_ptr(),
                self.directory.as_raw_fd(),
                to.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        })?;
        Ok(())
    }
}
