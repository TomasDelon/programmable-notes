//! Single-file relocation under an existing vault grant. The filename encodes
//! only opaque lock subjects. The checked payload records the authorized paths.
use super::{
    coordination::{self, Claim, DurablePermits},
    record, EndpointObservation, Inspection, IntentError, MoveIntent, RelocationIntents,
};
use crate::{
    directory_subject,
    preparation::{at, file_identity, named_matches},
    Error, Store, Vault,
};
use serde::Serialize;
use std::{
    ffi::CString,
    fs::File,
    io::Write,
    os::{fd::AsRawFd, unix::fs::MetadataExt},
    path::Path,
};
const UNAVAILABLE: Error = Error::Rejected("File move evidence is unavailable");
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum FileMoveOutcome {
    Confirmed { revision: String },
    Refused,
    Uncertain,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingFileMove {
    pub operation_id: String,
    pub source_path: String,
    pub destination_path: String,
    pub status: &'static str,
    pub source: &'static str,
    pub destination: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observation_id: Option<String>,
}
#[derive(Clone)]
pub(crate) struct RecoveryDelivery {
    intent: MoveIntent,
    row: PendingFileMove,
    retired: bool,
}
#[derive(Clone)]
pub(crate) struct LiveDelivery {
    operation: String,
    binding: String,
    destination: String,
    outcome: FileMoveOutcome,
    expects_receipt: bool,
    retired: bool,
}
pub(crate) struct LiveMoveLease {
    operation: String,
    _file: File,
    before_dispatch: bool,
}
pub fn configure_file_moves(app_data: &Path) -> Result<(), Error> {
    coordination::configure(app_data)
}
fn valid_operation(grant: &str, operation: &str) -> bool {
    record::valid_id(grant) && record::valid_id(operation) && grant[..16] == operation[..16]
}
fn binding(grant: &str, revision: &str, source: &str, destination: &str) -> String {
    coordination::hash(&[
        b"move-binding",
        grant.as_bytes(),
        revision.as_bytes(),
        source.as_bytes(),
        destination.as_bytes(),
    ])
}
fn new_revision(id: &str, grant_binding: &str) -> String {
    coordination::hash(&[b"move-revision", id.as_bytes(), grant_binding.as_bytes()])[..32]
        .to_owned()
}
fn get(lock: &DurablePermits, claim: &Claim) -> Result<MoveIntent, IntentError> {
    let reader = RelocationIntents {
        directory: lock.directory.try_clone()?,
    };
    let (bytes, entry) = reader.read_private_record(&claim.name())?;
    let intent = record::decode_active(&bytes, &claim.id, &lock.directory, &entry)?;
    let mut expected = Claim::from_intent(&intent);
    expected.phase = claim.phase.clone();
    let mut legacy = Claim::numeric(&intent);
    legacy.phase = claim.phase.clone();
    if (expected != *claim && legacy != *claim) || intent.grant_binding.is_none() {
        return Err(IntentError::Rejected("File move subjects changed"));
    }
    Ok(intent)
}
fn stage(lock: &DurablePermits, intent: &MoveIntent) -> Result<File, IntentError> {
    let mut file = at(&lock.directory, ".", libc::O_TMPFILE | libc::O_RDWR, 0o600)?;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let bytes = record::encode_active(intent, &lock.directory, &file)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    #[cfg(test)]
    super::tests::interrupt_at("move-before-link")?;
    Ok(file)
}
enum PublicationFailure {
    BeforeLink,
    Linked(File),
}
fn publish(
    lock: &DurablePermits,
    claim: &Claim,
    intent: &MoveIntent,
) -> Result<File, PublicationFailure> {
    let file = stage(lock, intent).map_err(|_| PublicationFailure::BeforeLink)?;
    let pinned = CString::new(format!("/proc/self/fd/{}", file.as_raw_fd())).unwrap();
    let name = CString::new(claim.name()).unwrap();
    #[cfg(test)]
    let inject_absence = super::tests::interrupt_at("move-link-absent").is_err();
    #[cfg(not(test))]
    let inject_absence = false;
    if inject_absence
        || unsafe {
            libc::linkat(
                libc::AT_FDCWD,
                pinned.as_ptr(),
                lock.directory.as_raw_fd(),
                name.as_ptr(),
                libc::AT_SYMLINK_FOLLOW,
            )
        } < 0
    {
        // The global namespace is exclusively held. Settle even an unusual
        // link error using an actual absence check before reporting refusal.
        return Err(match at(&lock.directory, &claim.name(), libc::O_PATH, 0) {
            Err(crate::preparation::Error::Io(error))
                if error.kind() == std::io::ErrorKind::NotFound
                    && lock.directory.sync_all().is_ok() =>
            {
                PublicationFailure::BeforeLink
            }
            _ => PublicationFailure::Linked(file),
        });
    }
    #[cfg(test)]
    if super::tests::interrupt_at("move-after-link").is_err() {
        return Err(PublicationFailure::Linked(file));
    }
    if lock.directory.sync_all().is_err() || !get(lock, claim).is_ok_and(|stored| stored == *intent)
    {
        return Err(PublicationFailure::Linked(file));
    }
    Ok(file)
}
fn transition(
    lock: &DurablePermits,
    claim: &Claim,
    phase: &str,
    intent: &MoveIntent,
) -> Result<(), IntentError> {
    let Some(actual) = lock.find(&claim.id) else {
        return Err(IntentError::Incomplete);
    };
    if actual != claim || get(lock, actual)? != *intent {
        return Err(IntentError::Incomplete);
    }
    let mut terminal = claim.clone();
    terminal.phase = phase.into();
    let before = CString::new(claim.name()).unwrap();
    let after = CString::new(terminal.name()).unwrap();
    let dir = lock.directory.as_raw_fd();
    if unsafe {
        libc::renameat2(
            dir,
            before.as_ptr(),
            dir,
            after.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } < 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    lock.directory.sync_all()?;
    if get(lock, &terminal)? != *intent {
        return Err(IntentError::Incomplete);
    }
    Ok(())
}
fn placement(
    intent: &MoveIntent,
    vault: &Vault,
) -> Result<(EndpointObservation, EndpointObservation), IntentError> {
    match intent.clone().inspect(vault) {
        Inspection::ArmedUnconfirmed {
            source,
            destination,
            ..
        } => Ok((source, destination)),
        _ => Err(IntentError::Rejected("File move vault changed")),
    }
}
fn matches_expected(before: &crate::linux::Snapshot, expected: &super::ExpectedFile) -> bool {
    file_identity(&before.metadata) == expected.identity
        && before.metadata.mode() & 0o7777 == expected.mode
        && before.metadata.uid() == expected.uid
        && before.metadata.gid() == expected.gid
        && before
            .digest
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
            == expected.contents.sha256
}
fn finish_rename(vault: &Vault, intent: &MoveIntent) -> Result<bool, IntentError> {
    let (source, _) = vault.select_source(&intent.source.logical_path)?;
    let target = vault.prepare_create(&intent.destination.logical_path)?;
    if directory_subject::observe_move(source.parent_descriptor())? != intent.source.parent
        || directory_subject::observe_move(target.parent_descriptor())? != intent.destination.parent
    {
        return Ok(false);
    }
    let (pinned, before) = source.pin_regular()?;
    if let Some(expected) = &intent.source_generation {
        if !expected.same_subject(&directory_subject::regular(&pinned, &intent.source.parent)?) {
            return Ok(false);
        }
    }
    if !matches_expected(&before, &intent.expected) {
        return Ok(false);
    }
    source.validate_observed_name(&before)?;
    if target.entry_exists()? {
        return Ok(false);
    }
    // Resolve both parents from the selected root again after reading source bytes.
    // These are pre-dispatch observations. External writers do not take our locks.
    for endpoint in [&intent.source, &intent.destination] {
        let latest = vault.prepare_create(&endpoint.logical_path)?;
        if directory_subject::observe_move(latest.parent_descriptor())? != endpoint.parent {
            return Ok(false);
        }
    }
    source.validate_observed_name(&before)?;
    #[cfg(test)]
    super::tests::before_file_rename();
    let src = source.endpoint()?.2;
    let dst = target.endpoint()?.2;
    if unsafe {
        libc::renameat2(
            source.parent_descriptor().as_raw_fd(),
            src.as_ptr(),
            target.parent_descriptor().as_raw_fd(),
            dst.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } < 0
    {
        let error = std::io::Error::last_os_error();
        if matches!(error.raw_os_error(), Some(libc::EEXIST | libc::EXDEV)) {
            return Ok(false);
        }
        return Err(error.into());
    }
    #[cfg(test)]
    super::tests::after_file_rename();
    let source_sync = source.parent_descriptor().sync_all();
    let target_sync = target.parent_descriptor().sync_all();
    source_sync.and(target_sync)?;
    if placement(intent, vault)? != (EndpointObservation::Absent, EndpointObservation::Expected) {
        return Err(IntentError::Incomplete);
    }
    Ok(true)
}
impl Store {
    fn consume_move_id(&mut self, grant: &str, id: &str) -> bool {
        let Some(grant) = self.grants.get_mut(grant) else {
            return false;
        };
        if !record::valid_id(id) || id <= grant.move_watermark.as_str() {
            return false;
        }
        grant.move_watermark = id.into();
        true
    }
    fn remember_move(
        &mut self,
        grant: &str,
        id: &str,
        binding: &str,
        destination: &str,
        outcome: FileMoveOutcome,
        expects_receipt: bool,
    ) -> FileMoveOutcome {
        self.move_deliveries.insert(
            grant.into(),
            LiveDelivery {
                operation: id.into(),
                binding: binding.into(),
                destination: destination.into(),
                outcome: outcome.clone(),
                expects_receipt,
                retired: false,
            },
        );
        outcome
    }
    fn move_grant_matches(&self, vault: &Vault, id: &str) -> bool {
        self.grants.get(id).is_some_and(|grant| {
            grant
                .vault_origin
                .as_ref()
                .is_some_and(|v| std::sync::Arc::ptr_eq(v, &vault.origin))
        })
    }
    fn rebind_move(
        &mut self,
        vault: &Vault,
        grant_id: &str,
        previous: &str,
        intent: &MoveIntent,
    ) -> Result<FileMoveOutcome, IntentError> {
        if !self.move_grant_matches(vault, grant_id)
            || intent.grant_binding.as_deref()
                != Some(
                    binding(
                        grant_id,
                        previous,
                        &intent.source.logical_path,
                        &intent.destination.logical_path,
                    )
                    .as_str(),
                )
        {
            return Err(IntentError::Incomplete);
        }
        let revision = new_revision(
            &intent.operation_id,
            intent
                .grant_binding
                .as_deref()
                .ok_or(IntentError::Incomplete)?,
        );
        if placement(intent, vault)? != (EndpointObservation::Absent, EndpointObservation::Expected)
        {
            return Err(IntentError::Incomplete);
        }
        let (file, contents) = vault.select_source(&intent.destination.logical_path)?;
        let snap = file.snapshot.as_ref().ok_or(IntentError::Incomplete)?;
        if directory_subject::observe_move(file.parent_descriptor())? != intent.destination.parent
            || file_identity(&snap.metadata) != intent.expected.identity
            || snap.metadata.mode() & 0o7777 != intent.expected.mode
            || snap.metadata.uid() != intent.expected.uid
            || snap.metadata.gid() != intent.expected.gid
            || crate::snapshots::SourceIdentity::of(&contents) != intent.expected.contents
        {
            return Err(IntentError::Incomplete);
        }
        file.validate_observed_name(snap)?;
        let grant = self
            .grants
            .get_mut(grant_id)
            .ok_or(IntentError::Incomplete)?;
        if grant.revision != previous
            && (grant.revision != revision || grant.logical_path != intent.destination.logical_path)
        {
            return Err(IntentError::Incomplete);
        }
        grant.revision = revision.clone();
        grant.file = file;
        grant.logical_path = intent.destination.logical_path.clone();
        grant.observations.clear();
        grant.watch = None;
        Ok(FileMoveOutcome::Confirmed { revision })
    }
    pub fn move_vault_file(
        &mut self,
        vault: &Vault,
        grant: &str,
        revision: &str,
        source: &str,
        destination: &str,
        operation: &str,
    ) -> FileMoveOutcome {
        if !self.move_grant_matches(vault, grant) || !valid_operation(grant, operation) {
            return FileMoveOutcome::Refused;
        }
        if self.move_leases.contains_key(grant) {
            return FileMoveOutcome::Uncertain;
        }
        let key = binding(grant, revision, source, destination);
        let lock = match coordination::exclusive() {
            Ok(lock) => lock,
            Err(IntentError::Rejected("File moves require trusted coordination")) => {
                if !self.consume_move_id(grant, operation) {
                    return FileMoveOutcome::Uncertain;
                }
                return self.remember_move(
                    grant,
                    operation,
                    &key,
                    destination,
                    FileMoveOutcome::Refused,
                    false,
                );
            }
            Err(_) => return FileMoveOutcome::Uncertain,
        };
        if lock.find(operation).is_some()
            || lock.folder(operation).is_some()
            || !self.consume_move_id(grant, operation)
        {
            return FileMoveOutcome::Uncertain;
        }
        let refuse = |store: &mut Self| {
            store.remember_move(
                grant,
                operation,
                &key,
                destination,
                FileMoveOutcome::Refused,
                false,
            )
        };
        if self
            .grants
            .get(grant)
            .is_none_or(|g| g.logical_path != source || g.revision != revision)
            || lock.at_capacity()
        {
            return refuse(self);
        }
        let Ok(mut intent) =
            MoveIntent::capture(self, vault, grant, revision, destination, operation)
        else {
            return refuse(self);
        };
        let upgrade = |intent: &mut MoveIntent| -> Result<(), IntentError> {
            let source = vault.prepare_create(&intent.source.logical_path)?;
            let target = vault.prepare_create(&intent.destination.logical_path)?;
            for file in [&source, &target] {
                lock.check_folder(file.parent_descriptor(), file.endpoint()?.2)?;
            }
            for (id, fd) in [
                (&mut intent.root, vault.root_descriptor()),
                (&mut intent.source.parent, source.parent_descriptor()),
                (&mut intent.destination.parent, target.parent_descriptor()),
            ] {
                if directory_subject::observe(fd)? != *id {
                    return Err(IntentError::Incomplete);
                }
                *id = directory_subject::observe_move(fd)?;
            }
            let (pinned, current) = source.pin_regular()?;
            if !matches_expected(&current, &intent.expected) {
                return Err(IntentError::Incomplete);
            }
            source.validate_observed_name(&current)?;
            intent.source_generation =
                Some(directory_subject::regular(&pinned, &intent.source.parent)?);
            Ok(())
        };
        if upgrade(&mut intent).is_err() {
            return refuse(self);
        }
        if !intent.root.persistent_volume()
            || !intent.source.parent.persistent_volume()
            || !intent.destination.parent.persistent_volume()
        {
            return refuse(self);
        }
        intent.grant_binding = Some(key.clone());
        let claim = Claim::from_intent(&intent);
        if lock
            .claims
            .iter()
            .any(|other| other.overlaps(&claim) || other.overlaps(&Claim::numeric(&intent)))
        {
            return refuse(self);
        }
        let Ok(reservation) = self.reserve_relocation(vault, grant, revision, destination) else {
            return refuse(self);
        };
        let lease = match publish(&lock, &claim, &intent) {
            Ok(lease) => lease,
            Err(error) => {
                let _ = reservation.release_confirmed();
                return match error {
                    PublicationFailure::BeforeLink => refuse(self),
                    PublicationFailure::Linked(file) => {
                        self.move_leases.insert(
                            grant.into(),
                            LiveMoveLease {
                                operation: operation.into(),
                                _file: file,
                                before_dispatch: true,
                            },
                        );
                        self.remember_move(
                            grant,
                            operation,
                            &key,
                            destination,
                            FileMoveOutcome::Uncertain,
                            true,
                        )
                    }
                };
            }
        };
        self.move_leases.insert(
            grant.into(),
            LiveMoveLease {
                operation: operation.into(),
                _file: lease,
                before_dispatch: false,
            },
        );
        // Keep the source inode and both original parent descriptors pinned across the rename.
        // On interruption the persisted subject claim continues to protect cooperating writers.
        drop(lock);
        let renamed = finish_rename(vault, &intent);
        let Ok(lock) = coordination::exclusive() else {
            let _ = reservation.release_confirmed();
            return FileMoveOutcome::Uncertain;
        };
        if reservation.release_confirmed().is_err() {
            return FileMoveOutcome::Uncertain;
        }
        let Ok(applied) = renamed else {
            return FileMoveOutcome::Uncertain;
        };
        if transition(
            &lock,
            &claim,
            if applied { "done" } else { "refused" },
            &intent,
        )
        .is_err()
        {
            return FileMoveOutcome::Uncertain;
        }
        let result = if applied {
            self.rebind_move(vault, grant, revision, &intent)
                .unwrap_or(FileMoveOutcome::Uncertain)
        } else {
            FileMoveOutcome::Refused
        };
        self.remember_move(grant, operation, &key, destination, result, true)
    }
    pub fn inspect_vault_file_move(
        &mut self,
        vault: &Vault,
        grant: &str,
        revision: &str,
        source: &str,
        destination: &str,
        operation: &str,
    ) -> FileMoveOutcome {
        if !self.move_grant_matches(vault, grant) || !valid_operation(grant, operation) {
            return FileMoveOutcome::Uncertain;
        }
        if self
            .move_leases
            .get(grant)
            .is_some_and(|lease| lease.operation != operation)
        {
            return FileMoveOutcome::Uncertain;
        }
        let key = binding(grant, revision, source, destination);
        if let Some(live) = self.move_deliveries.get(grant).filter(|live| {
            live.operation == operation && live.binding == key && !live.expects_receipt
        }) {
            return live.outcome.clone();
        }
        let Ok(lock) = coordination::exclusive() else {
            return FileMoveOutcome::Uncertain;
        };
        let Some(claim) = lock.find(operation) else {
            if self
                .move_leases
                .get(grant)
                .is_some_and(|lease| lease.before_dispatch && lease.operation == operation)
                && self
                    .move_deliveries
                    .get(grant)
                    .is_some_and(|live| live.binding == key && live.operation == operation)
                && lock.directory.sync_all().is_ok()
            {
                return self.remember_move(
                    grant,
                    operation,
                    &key,
                    destination,
                    FileMoveOutcome::Refused,
                    false,
                );
            }
            if let Some(live) = self
                .move_deliveries
                .get(grant)
                .filter(|live| live.operation == operation)
            {
                return if live.binding == key
                    && live.destination == destination
                    && (!live.expects_receipt || live.retired)
                {
                    live.outcome.clone()
                } else {
                    FileMoveOutcome::Uncertain
                };
            }
            if self
                .grants
                .get(grant)
                .is_none_or(|g| g.logical_path != source || g.revision != revision)
                || !self.consume_move_id(grant, operation)
            {
                return FileMoveOutcome::Uncertain;
            }
            return self.remember_move(
                grant,
                operation,
                &key,
                destination,
                FileMoveOutcome::Refused,
                false,
            );
        };
        let Ok(intent) = get(&lock, claim) else {
            return FileMoveOutcome::Uncertain;
        };
        if intent.grant_binding.as_deref() != Some(&key)
            || intent.source.logical_path != source
            || intent.destination.logical_path != destination
            || directory_subject::observe_move(vault.root_descriptor())
                .ok()
                .as_ref()
                != Some(&intent.root)
        {
            return FileMoveOutcome::Uncertain;
        }
        if lock.directory.sync_all().is_err() {
            return FileMoveOutcome::Uncertain;
        }
        let outcome = match claim.phase.as_str() {
            "done" => self
                .rebind_move(vault, grant, revision, &intent)
                .unwrap_or(FileMoveOutcome::Uncertain),
            "refused" => FileMoveOutcome::Refused,
            _ => FileMoveOutcome::Uncertain,
        };
        self.remember_move(grant, operation, &key, destination, outcome, true)
    }
    pub fn acknowledge_vault_file_move(
        &mut self,
        vault: &Vault,
        grant: &str,
        revision: &str,
        source: &str,
        destination: &str,
        operation: &str,
    ) -> Result<(), Error> {
        if !self.move_grant_matches(vault, grant) {
            return Err(UNAVAILABLE);
        }
        let key = binding(grant, revision, source, destination);
        let live = self
            .move_deliveries
            .get_mut(grant)
            .filter(|v| {
                v.operation == operation
                    && v.binding == key
                    && v.destination == destination
                    && v.outcome != FileMoveOutcome::Uncertain
            })
            .ok_or(UNAVAILABLE)?;
        let lock = match coordination::exclusive() {
            Ok(lock) => lock,
            Err(IntentError::Rejected("File moves require trusted coordination"))
                if live.outcome == FileMoveOutcome::Refused =>
            {
                return Ok(())
            }
            Err(_) => return Err(UNAVAILABLE),
        };
        if let Some(claim) = lock.find(operation) {
            let intent = get(&lock, claim).map_err(|_| UNAVAILABLE)?;
            let expected_phase = if matches!(live.outcome, FileMoveOutcome::Confirmed { .. }) {
                "done"
            } else {
                "refused"
            };
            if claim.phase != expected_phase
                || intent.grant_binding.as_deref() != Some(&key)
                || intent.source.logical_path != source
                || intent.destination.logical_path != destination
                || directory_subject::observe_move(vault.root_descriptor())? != intent.root
            {
                return Err(UNAVAILABLE);
            }
            let name = claim.name();
            let file = at(&lock.directory, &name, libc::O_PATH, 0).map_err(|_| UNAVAILABLE)?;
            named_matches(&lock.directory, &name, &file).map_err(|_| UNAVAILABLE)?;
            if unsafe {
                libc::unlinkat(
                    lock.directory.as_raw_fd(),
                    CString::new(name).unwrap().as_ptr(),
                    0,
                )
            } < 0
            {
                return Err(std::io::Error::last_os_error().into());
            }
            live.retired = true;
        } else if live.expects_receipt && !live.retired {
            return Err(UNAVAILABLE);
        }
        live.retired = true;
        lock.directory.sync_all()?;
        self.move_leases.remove(grant);
        Ok(())
    }
    /// The caller must first durably retain the canonical draft. This command drops
    /// only its exact in-process grant and watcher; durable move evidence stays intact.
    pub fn release_file_move_for_recovery(
        &mut self,
        vault: &Vault,
        grant: &str,
        revision: &str,
        source: &str,
        destination: &str,
        operation: &str,
    ) -> Result<(), Error> {
        if !valid_operation(grant, operation)
            || !record::valid_id(revision)
            || source == destination
        {
            return Err(UNAVAILABLE);
        }
        crate::vault::validate_source_path(source)?;
        crate::vault::validate_source_path(destination)?;
        // This response reports only the current absence of the opaque grant.
        // No path, outcome or historical closure is asserted for an absent grant.
        if !self.grants.contains_key(grant) {
            return Ok(());
        }
        let key = binding(grant, revision, source, destination);
        if !self.move_grant_matches(vault, grant) {
            return Err(UNAVAILABLE);
        }
        let current = self.grants.get(grant).ok_or(UNAVAILABLE)?;
        if !(current.logical_path == source && current.revision == revision
            || current.logical_path == destination
                && current.revision == new_revision(operation, &key))
        {
            return Err(UNAVAILABLE);
        }
        let lock = coordination::exclusive().map_err(|_| UNAVAILABLE)?;
        if let Some(claim) = lock.find(operation) {
            let retained = get(&lock, claim).map_err(|_| UNAVAILABLE)?;
            if retained.grant_binding.as_deref() != Some(&key)
                || retained.root != directory_subject::observe_move(vault.root_descriptor())?
                || retained.source.logical_path != source
                || retained.destination.logical_path != destination
            {
                return Err(UNAVAILABLE);
            }
            lock.directory.sync_all()?;
        } else {
            // An undelivered begin can arrive after this close. Only retire an
            // unused ID or the exact live witness that no rename was dispatched.
            lock.directory.sync_all()?;
            let delivery = self.move_deliveries.get(grant);
            let exact = delivery.filter(|d| d.operation == operation && d.binding == key);
            let before_dispatch = self
                .move_leases
                .get(grant)
                .is_some_and(|l| l.operation == operation && l.before_dispatch)
                && exact.is_some();
            let terminal = exact.is_some_and(|d| {
                d.outcome != FileMoveOutcome::Uncertain && (!d.expects_receipt || d.retired)
            });
            let unused =
                !self.move_leases.contains_key(grant) && self.consume_move_id(grant, operation);
            if !(before_dispatch || terminal || unused) {
                return Err(UNAVAILABLE);
            }
        }
        self.close(grant)?;
        Ok(())
    }
}
fn observed_row(
    vault: &Vault,
    claim: &Claim,
    intent: &MoveIntent,
) -> Result<PendingFileMove, IntentError> {
    let (source, destination) = placement(intent, vault)?;
    fn label(state: EndpointObservation) -> &'static str {
        match state {
            EndpointObservation::Absent => "absent",
            EndpointObservation::Expected => "matches",
            EndpointObservation::Other(_) => "different",
            EndpointObservation::ParentChanged => "parentChanged",
            EndpointObservation::Unavailable => "unavailable",
        }
    }
    Ok(PendingFileMove {
        operation_id: claim.id.clone(),
        source_path: intent.source.logical_path.clone(),
        destination_path: intent.destination.logical_path.clone(),
        status: match claim.phase.as_str() {
            "done" => "confirmed",
            "refused" => "refused",
            _ => "uncertain",
        },
        source: label(source),
        destination: label(destination),
        observation_id: None,
    })
}
pub fn pending_vault_file_moves(vault: &Vault) -> Result<Vec<PendingFileMove>, IntentError> {
    let lock = coordination::read_permit()?
        .ok_or(IntentError::Rejected("File moves are not configured"))?;
    let root = directory_subject::observe_move(vault.root_descriptor())?;
    let mut result = vec![];
    for claim in &lock.claims {
        let intent = get(&lock, claim)?;
        let current = if intent.root.persistent_volume() {
            root.clone()
        } else {
            directory_subject::observe(vault.root_descriptor())?
        };
        if intent.root.same_subject(&current) {
            result.push(observed_row(vault, claim, &intent)?);
        } else if intent.root.file == root.file && !intent.root.persistent_volume() {
            return Err(IntentError::Rejected(
                "A retained file move has an unavailable mount identity",
            ));
        }
    }
    Ok(result)
}
pub fn inspect_pending_vault_file_move(
    vault: &Vault,
    operation: &str,
) -> Result<PendingFileMove, IntentError> {
    let lock = coordination::read_permit()?.ok_or(IntentError::Incomplete)?;
    let claim = lock.find(operation).ok_or(IntentError::Incomplete)?;
    let intent = get(&lock, claim)?;
    let mut row = observed_row(vault, claim, &intent)?;
    row.observation_id = Some(crate::random_id()?);
    *vault
        .move_inspection
        .lock()
        .map_err(|_| IntentError::Incomplete)? = Some(RecoveryDelivery {
        row: row.clone(),
        intent,
        retired: false,
    });
    Ok(row)
}
pub fn acknowledge_pending_vault_file_move(
    vault: &Vault,
    operation: &str,
    observation: &str,
) -> Result<(), IntentError> {
    let lock = coordination::exclusive()?;
    let mut delivery = vault
        .move_inspection
        .lock()
        .map_err(|_| IntentError::Incomplete)?;
    let previous = delivery
        .as_mut()
        .filter(|d| {
            d.row.operation_id == operation && d.row.observation_id.as_deref() == Some(observation)
        })
        .ok_or(IntentError::Incomplete)?;
    let Some(claim) = lock.find(operation) else {
        if previous.retired {
            lock.directory.sync_all()?;
            return Ok(());
        }
        return Err(IntentError::Incomplete);
    };
    let intent = get(&lock, claim)?;
    if previous.retired || intent != previous.intent {
        return Err(IntentError::Incomplete);
    }
    let mut now = observed_row(vault, claim, &intent)?;
    now.observation_id = Some(observation.into());
    if now != previous.row {
        return Err(IntentError::Incomplete);
    }
    let name = claim.name();
    let file = at(&lock.directory, &name, libc::O_RDONLY, 0)?;
    // The publisher holds this inode across dispatch and durable receipt promotion.
    // A surviving mover cannot race an acknowledgement from another editor.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } < 0 {
        return Err(IntentError::Incomplete);
    }
    let current = (now.source, now.destination);
    if !matches!(current, ("matches", "absent") | ("absent", "matches")) {
        return Err(IntentError::Incomplete);
    }
    for endpoint in [&intent.source, &intent.destination] {
        let captured = vault.prepare_create(&endpoint.logical_path)?;
        if !endpoint
            .parent
            .same_subject(&directory_subject::observe_move(
                captured.parent_descriptor(),
            )?)
        {
            return Err(IntentError::Incomplete);
        }
        captured.parent_descriptor().sync_all()?;
    }
    let mut checked = observed_row(vault, claim, &intent)?;
    checked.observation_id = Some(observation.into());
    if checked != now {
        return Err(IntentError::Incomplete);
    }
    named_matches(&lock.directory, &name, &file)?;
    if unsafe {
        libc::unlinkat(
            lock.directory.as_raw_fd(),
            CString::new(name).unwrap().as_ptr(),
            0,
        )
    } < 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    previous.retired = true;
    lock.directory.sync_all()?;
    Ok(())
}

#[cfg(test)]
pub(super) fn verify_mount_identity_controls(vault: &Vault, store: &Store, note: &crate::Document) {
    let source = vault.prepare_create("one.md").unwrap();
    let target = vault.prepare_create("folder/two.md").unwrap();
    let make = |seq: u64| {
        let operation = format!("{}{:016x}", &note.id[..16], seq);
        let mut intent = MoveIntent::capture(
            store,
            vault,
            &note.id,
            &note.revision,
            "folder/two.md",
            &operation,
        )
        .unwrap();
        intent.root = directory_subject::observe_move(vault.root_descriptor()).unwrap();
        intent.source.parent = directory_subject::observe_move(source.parent_descriptor()).unwrap();
        intent.destination.parent =
            directory_subject::observe_move(target.parent_descriptor()).unwrap();
        intent.grant_binding = Some(binding(&note.id, &note.revision, "one.md", "folder/two.md"));
        intent
    };
    let mut renumbered = make(1);
    let same_claim = Claim::from_intent(&renumbered);
    for id in [
        &mut renumbered.root.file,
        &mut renumbered.source.parent.file,
        &mut renumbered.destination.parent.file,
        &mut renumbered.expected.identity,
    ] {
        id.device ^= 1;
    }
    assert_eq!(Claim::from_intent(&renumbered), same_claim);
    let lock = coordination::exclusive().unwrap();
    let file = publish(&lock, &same_claim, &renumbered).ok().unwrap();
    record::check_custody_controls(&lock.directory, &file, &renumbered);
    drop(file);
    drop(lock);
    let pending = pending_vault_file_moves(vault).unwrap();
    assert_eq!(
        (pending[0].source, pending[0].destination),
        ("matches", "absent")
    );
    let mut independent = Store::default();
    assert!(independent
        .create_vault(vault, "folder/two.md", "must stay absent")
        .is_err());
    let row = inspect_pending_vault_file_move(vault, &renumbered.operation_id).unwrap();
    acknowledge_pending_vault_file_move(
        vault,
        &renumbered.operation_id,
        row.observation_id.as_deref().unwrap(),
    )
    .unwrap();

    let mut old = make(2);
    // Model a boot-scoped legacy record on exactly the same numeric directory.
    let mut id = serde_json::to_value(&old.root).unwrap();
    id["volume"] =
        serde_json::json!({"Mounted":{"boot":"00000000-0000-0000-0000-000000000000","mount":1}});
    old.root = serde_json::from_value(id).unwrap();
    let claim = Claim::numeric(&old);
    let lock = coordination::exclusive().unwrap();
    assert!(publish(&lock, &claim, &old).is_ok());
    drop(lock);
    assert!(pending_vault_file_moves(vault).is_err());
    assert!(independent
        .create_vault(vault, "folder/two.md", "must stay absent")
        .is_err());
    // Isolated fixture cleanup after verifying the inaccessible evidence was retained.
    assert!(coordination::exclusive()
        .unwrap()
        .find(&old.operation_id)
        .is_some());
}
