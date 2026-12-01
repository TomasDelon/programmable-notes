//! Private vault-local note custody and the checked native move into Trash.
use super::{
    coordination::{self, Claim, DurablePermits},
    file_move::{finish_rename, get, publish, PublicationFailure},
    record::{self, FileMoveKind},
    ExpectedFile, Inspection, IntentError, MoveEndpoint, MoveIntent, RelocationIntents,
    MAX_RECORD_BYTES,
};
use crate::{
    directory_subject::{boot_id, mount_id, observe_move, regular, DirectoryId},
    linux::{check_observed_owner, AuthorizedFile},
    preparation::{self, at, create_file, file_identity, named_matches, private_directory},
    snapshots::SourceIdentity,
    vault::{validate_source_path, DirectoryStamp},
    Error, Saved, Store, Vault,
};
use serde::{Deserialize, Serialize};
use std::{
    ffi::{CString, OsStr},
    fs::{File, ReadDir},
    io::{ErrorKind, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, PermissionsExt},
    },
    path::Path,
    sync::Arc,
};

const PRIVATE_ROOT: &str = ".programmable-notes";
const TRASH: &str = "trash-v1";
const MANIFEST: &str = "intent.json";
const RESTORE_INTENT: &str = "restore-intent.json";
const RESTORE_REVIEW: &str = "restore-review.json";
const UNAVAILABLE: IntentError = IntentError::Rejected("Vault Trash custody is unavailable");
const RESIDUE_PAGE_WORK: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTrashPreparation {
    pub operation_id: String,
    pub original_path: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct NoteTrashIntent {
    schema: u32,
    operation_id: String,
    original_path: String,
    grant_binding: String,
    vault: DirectoryId,
    parent: DirectoryId,
    note: DirectoryId,
    expected: ExpectedFile,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Custody {
    trash: DirectoryId,
    slot: DirectoryId,
    manifest: DirectoryId,
    intent: NoteTrashIntent,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Envelope<T> {
    custody: T,
    checksum: String,
}

fn encode(custody: &Custody) -> Result<Vec<u8>, IntentError> {
    encode_record(b"programmable-notes-vault-trash-prepared-v1", custody)
}

fn encode_record<T: Serialize>(domain: &[u8], custody: &T) -> Result<Vec<u8>, IntentError> {
    let payload = serde_json::to_vec(custody).map_err(|_| UNAVAILABLE)?;
    let checksum = coordination::hash(&[domain, &payload]);
    let bytes = serde_json::to_vec(&Envelope { custody, checksum }).map_err(|_| UNAVAILABLE)?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err(UNAVAILABLE);
    }
    Ok(bytes)
}

fn mkdir(parent: &File, name: &str) -> std::io::Result<()> {
    let name = CString::new(name).expect("Known private component");
    // Both names and the descriptor are checked by the scoped caller.
    if unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

fn named_directory(parent: &File, name: &str, mount: u64) -> Result<Option<File>, IntentError> {
    let directory = match at(parent, name, libc::O_DIRECTORY | libc::O_RDONLY, 0) {
        Ok(directory) => directory,
        Err(preparation::Error::Io(error)) if error.kind() == ErrorKind::NotFound => {
            return Ok(None)
        }
        Err(_) => return Err(UNAVAILABLE),
    };
    let metadata = directory.metadata()?;
    private_directory(&metadata)?;
    named_matches(parent, name, &directory)?;
    if metadata.dev() != parent.metadata()?.dev()
        || mount_id(&directory, libc::STATX_MNT_ID)? != mount
    {
        return Err(UNAVAILABLE);
    }
    Ok(Some(directory))
}

fn trash_directory(vault: &Vault, create: bool) -> Result<Option<(File, u64)>, IntentError> {
    let mut directory = vault.root_descriptor().try_clone()?;
    let mount = mount_id(&directory, libc::STATX_MNT_ID)?;
    for name in [PRIVATE_ROOT, TRASH] {
        directory = if let Some(next) = named_directory(&directory, name, mount)? {
            next
        } else if create {
            match mkdir(&directory, name) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            let next = named_directory(&directory, name, mount)?.ok_or(UNAVAILABLE)?;
            directory.sync_all()?;
            next
        } else {
            return Ok(None);
        };
    }
    Ok(Some((directory, mount)))
}

fn note_path(path: &str) -> Result<(), IntentError> {
    validate_source_path(path)?;
    let extension = Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if !extension.eq_ignore_ascii_case("md") && !extension.eq_ignore_ascii_case("mdx") {
        return Err(IntentError::Rejected("Trash requires a note"));
    }
    Ok(())
}

fn binding(grant: &str, revision: &str, id: &str, original: &str) -> String {
    coordination::hash(&[
        b"trash-grant-binding-v1",
        grant.as_bytes(),
        revision.as_bytes(),
        id.as_bytes(),
        original.as_bytes(),
    ])
}

pub(super) fn private_payload_path(id: &str, original: &str) -> Result<String, IntentError> {
    if !record::valid_id(id) {
        return Err(UNAVAILABLE);
    }
    note_path(original)?;
    let leaf = original.rsplit('/').next().ok_or(UNAVAILABLE)?;
    Ok(format!("{PRIVATE_ROOT}/{TRASH}/{id}/{leaf}"))
}

fn read_slot(vault: &Vault, id: &str) -> Result<Option<(File, Custody)>, IntentError> {
    if !record::valid_id(id) {
        return Err(UNAVAILABLE);
    }
    let Some((trash, mount)) = trash_directory(vault, false)? else {
        return Ok(None);
    };
    let Some(slot) = named_directory(&trash, id, mount)? else {
        return Ok(None);
    };
    let reader = RelocationIntents { directory: slot };
    let (bytes, manifest) = reader.read_private_record(MANIFEST)?;
    let envelope: Envelope<Custody> = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
    let custody = envelope.custody;
    let current_slot = observe_move(&reader.directory)?;
    if encode(&custody)? != bytes
        || custody.intent.schema != 1
        || custody.intent.operation_id != id
        || !custody
            .intent
            .vault
            .same_subject(&observe_move(vault.root_descriptor())?)
        || !custody.trash.same_subject(&observe_move(&trash)?)
        || !custody.slot.same_subject(&current_slot)
        || !custody
            .manifest
            .same_subject(&regular(&manifest, &current_slot)?)
    {
        return Err(UNAVAILABLE);
    }
    note_path(&custody.intent.original_path)?;
    Ok(Some((reader.directory, custody)))
}

/// Read a prepared receipt only under a currently authorized vault root.
pub fn inspect_note_trash(
    vault: &Vault,
    id: &str,
) -> Result<Option<NoteTrashPreparation>, IntentError> {
    Ok(
        read_slot(vault, id)?.map(|(_, custody)| NoteTrashPreparation {
            operation_id: custody.intent.operation_id,
            original_path: custody.intent.original_path,
        }),
    )
}

/// Retain the checked original metadata in an exclusive private Trash slot.
/// The real note and its editing grant remain in their original location.
pub fn prepare_note_trash(
    store: &Store,
    vault: &Vault,
    grant_id: &str,
    revision: &str,
    id: &str,
) -> Result<NoteTrashPreparation, IntentError> {
    if !record::valid_id(id) {
        return Err(UNAVAILABLE);
    }
    let grant = store.grants.get(grant_id).ok_or(Error::UnknownGrant)?;
    if !grant.issued_by(vault) || grant.revision != revision {
        return Err(Error::StaleRevision.into());
    }
    note_path(&grant.logical_path)?;
    let (file, contents) = vault.select_source(&grant.logical_path)?;
    let (pinned, observed) = file.pin_regular()?;
    let baseline = grant.file.snapshot.as_ref().ok_or(Error::Conflict)?;
    if !baseline.matches(&observed) || file.endpoint()? != grant.file.endpoint()? {
        return Err(Error::Conflict.into());
    }
    file.snapshot
        .as_ref()
        .ok_or(Error::Conflict)?
        .validate_observed_match(&observed)?;
    file.validate_observed_name(&observed)?;
    let parent = observe_move(file.parent_descriptor())?;
    let root = observe_move(vault.root_descriptor())?;
    if !root.persistent_volume()
        || parent.file.device != root.file.device
        || mount_id(file.parent_descriptor(), libc::STATX_MNT_ID)?
            != mount_id(vault.root_descriptor(), libc::STATX_MNT_ID)?
    {
        return Err(UNAVAILABLE);
    }
    let intent = NoteTrashIntent {
        schema: 1,
        operation_id: id.into(),
        original_path: grant.logical_path.clone(),
        grant_binding: binding(grant_id, revision, id, &grant.logical_path),
        vault: root,
        note: regular(&pinned, &parent)?,
        parent,
        expected: ExpectedFile {
            identity: file_identity(&observed.metadata),
            contents: SourceIdentity::of(&contents),
            mode: observed.metadata.mode() & 0o7777,
            uid: observed.metadata.uid(),
            gid: observed.metadata.gid(),
        },
    };
    let (trash, mount) = trash_directory(vault, true)?.ok_or(UNAVAILABLE)?;
    match mkdir(&trash, id) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {
            return Err(IntentError::Rejected("Trash operation ID already used"))
        }
        Err(_) => return Err(IntentError::Incomplete),
    }
    let persist = || -> Result<(), IntentError> {
        let slot = named_directory(&trash, id, mount)?.ok_or(UNAVAILABLE)?;
        let mut manifest = create_file(&slot, MANIFEST)?;
        let subject = observe_move(&slot)?;
        let custody = Custody {
            trash: observe_move(&trash)?,
            manifest: regular(&manifest, &subject)?,
            slot: subject,
            intent,
        };
        manifest.write_all(&encode(&custody)?)?;
        manifest.sync_all()?;
        slot.sync_all()?;
        trash.sync_all()?;
        Ok(())
    };
    persist().map_err(|_| IntentError::Incomplete)?;
    inspect_note_trash(vault, id)
        .map_err(|_| IntentError::Incomplete)?
        .ok_or(IntentError::Incomplete)
}

fn payload_for_intent(
    vault: &Vault,
    intent: &MoveIntent,
    endpoint: &MoveEndpoint,
) -> Result<(File, String), Error> {
    let (id, original) = intent
        .trash_slot_for(endpoint)
        .ok_or(Error::Rejected("Vault Trash endpoint is invalid"))?;
    let (slot, custody) = read_slot(vault, id)
        .map_err(|_| Error::Rejected("Vault Trash payload is unavailable"))?
        .ok_or(Error::Rejected("Vault Trash slot is missing"))?;
    let path = private_payload_path(id, &custody.intent.original_path)
        .map_err(|_| Error::Rejected("Vault Trash path is invalid"))?;
    if original != custody.intent.original_path
        || endpoint.logical_path != path
        || !endpoint.parent.same_subject(&custody.slot)
        || !intent.root.same_subject(&custody.intent.vault)
        || intent.kind == Some(FileMoveKind::NoteTrash)
            && intent.grant_binding.as_deref() != Some(custody.intent.grant_binding.as_str())
    {
        return Err(Error::Rejected("Vault Trash intent changed"));
    }
    Ok((slot, path))
}

pub(super) fn prepare_payload(
    vault: &Vault,
    intent: &MoveIntent,
    endpoint: &MoveEndpoint,
) -> Result<AuthorizedFile, Error> {
    let (slot, path) = payload_for_intent(vault, intent, endpoint)?;
    let leaf = OsStr::new(
        path.rsplit('/')
            .next()
            .expect("Verified Trash payload path"),
    );
    AuthorizedFile::missing_anchored(slot, leaf, vault.display_root().join(&path))
}

pub(super) fn read_payload(
    vault: &Vault,
    intent: &MoveIntent,
    endpoint: &MoveEndpoint,
) -> Result<(AuthorizedFile, String), Error> {
    let (slot, path) = payload_for_intent(vault, intent, endpoint)?;
    let leaf = path
        .rsplit('/')
        .next()
        .expect("Verified Trash payload path");
    let pinned = at(&slot, leaf, libc::O_PATH, 0)
        .map_err(|_| Error::Rejected("Vault Trash payload is missing"))?;
    AuthorizedFile::select_anchored(
        slot,
        OsStr::new(leaf),
        vault.display_root().join(&path),
        pinned,
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoteTrashOutcome {
    Refused,
    Uncertain,
    /// The note is durably placed. Retain the protected claim and complete
    /// editor-session retirement before final acknowledgement.
    Placed,
}

fn move_intent(
    lock: &DurablePermits,
    store: &Store,
    vault: &Vault,
    grant_id: &str,
    revision: &str,
    id: &str,
) -> Result<MoveIntent, IntentError> {
    let (slot, custody) = read_slot(vault, id)?.ok_or(UNAVAILABLE)?;
    let original = custody.intent;
    let grant = store.grants.get(grant_id).ok_or(Error::UnknownGrant)?;
    if !grant.issued_by(vault)
        || grant.revision != revision
        || grant.logical_path != original.original_path
        || original.grant_binding != binding(grant_id, revision, id, &grant.logical_path)
    {
        return Err(Error::StaleRevision.into());
    }
    let (source, _) = vault.select_source(&original.original_path)?;
    let baseline = grant.file.snapshot.as_ref().ok_or(Error::Conflict)?;
    if source.endpoint()? != grant.file.endpoint()?
        || !source
            .snapshot
            .as_ref()
            .is_some_and(|snapshot| baseline.matches(snapshot))
    {
        return Err(Error::Conflict.into());
    }
    let path = private_payload_path(id, &original.original_path)?;
    let leaf = OsStr::new(
        path.rsplit('/')
            .next()
            .expect("Verified Trash payload path"),
    );
    let target = AuthorizedFile::missing_anchored(slot, leaf, vault.display_root().join(&path))?;
    if target.entry_exists()? {
        return Err(Error::Conflict.into());
    }
    for file in [&source, &target] {
        lock.check(
            file.parent_descriptor(),
            file.endpoint()?,
            file.snapshot.as_ref().map(|snapshot| &snapshot.metadata),
        )?;
    }
    Ok(MoveIntent {
        schema: 2,
        operation_id: id.into(),
        root: original.vault,
        source: MoveEndpoint {
            logical_path: original.original_path,
            parent: original.parent,
        },
        destination: MoveEndpoint {
            logical_path: path,
            parent: custody.slot,
        },
        expected: original.expected,
        grant_binding: Some(original.grant_binding),
        source_generation: Some(original.note),
        kind: Some(FileMoveKind::NoteTrash),
    })
}

/// Trusted-host filesystem transition. The caller must reserve the original
/// editing session before dispatch. No editable authority is minted in Trash.
pub fn place_prepared_note_trash(
    store: &Store,
    vault: &Vault,
    grant_id: &str,
    revision: &str,
    id: &str,
) -> NoteTrashOutcome {
    use NoteTrashOutcome::{Refused, Uncertain};
    if !record::valid_id(id) {
        return Refused;
    }
    let Ok(lock) = coordination::exclusive() else {
        return Uncertain;
    };
    if lock.find(id).is_some() || lock.folder(id).is_some() {
        return Uncertain;
    }
    if lock.at_capacity() {
        return Refused;
    }
    let Ok(intent) = move_intent(&lock, store, vault, grant_id, revision, id) else {
        return Refused;
    };
    dispatch(&lock, vault, &intent)
}

fn dispatch(lock: &DurablePermits, vault: &Vault, intent: &MoveIntent) -> NoteTrashOutcome {
    use NoteTrashOutcome::{Placed, Refused, Uncertain};
    let claim = Claim::from_intent(intent);
    let _lease = match publish(lock, &claim, intent) {
        Ok(lease) => lease,
        Err(PublicationFailure::BeforeLink) => return Refused,
        Err(PublicationFailure::Linked(_)) => return Uncertain,
    };
    if finish_rename(vault, intent).is_ok_and(|placed| placed) {
        Placed
    } else {
        Uncertain
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTrashObservation {
    pub operation_id: String,
    pub original_path: String,
    pub revision: String,
}

struct ObservedNote {
    file: AuthorizedFile,
    source: String,
    root: DirectoryId,
    parent: DirectoryId,
    note: DirectoryId,
    expected: ExpectedFile,
    fingerprint: Vec<u8>,
}

fn observe_file_at(
    vault: &Vault,
    intent: &MoveIntent,
    endpoint: &MoveEndpoint,
) -> Result<Option<ObservedNote>, IntentError> {
    observe_file_at_with(vault, intent, endpoint, || {})
}

fn observe_file_at_with(
    vault: &Vault,
    intent: &MoveIntent,
    endpoint: &MoveEndpoint,
    after_read: impl FnOnce(),
) -> Result<Option<ObservedNote>, IntentError> {
    let target = intent.prepare_endpoint(vault, endpoint)?;
    let root = observe_move(vault.root_descriptor())?;
    let parent = observe_move(target.parent_descriptor())?;
    if !intent.root.same_subject(&root) || !endpoint.parent.same_subject(&parent) {
        return Err(UNAVAILABLE);
    }
    if !target.entry_exists()? {
        return Ok(None);
    }
    let leaf = endpoint
        .logical_path
        .rsplit('/')
        .next()
        .ok_or(UNAVAILABLE)?;
    let pinned = at(target.parent_descriptor(), leaf, libc::O_PATH, 0)?;
    check_observed_owner(&pinned.metadata()?, unsafe { libc::geteuid() })?;
    let (file, contents) = AuthorizedFile::select_anchored(
        target.parent_descriptor().try_clone()?,
        OsStr::new(leaf),
        target.path.clone(),
        pinned,
    )?;
    after_read();
    let snapshot = file.snapshot.as_ref().ok_or(Error::Conflict)?;
    let latest = intent.prepare_endpoint(vault, endpoint)?;
    if !endpoint
        .parent
        .same_subject(&observe_move(latest.parent_descriptor())?)
        || latest.endpoint()? != file.endpoint()?
    {
        return Err(UNAVAILABLE);
    }
    let pinned = latest.pin_observed_name(snapshot)?;
    let note = regular(&pinned, &parent)?;
    let metadata = &snapshot.metadata;
    let expected = ExpectedFile {
        identity: file_identity(metadata),
        contents: SourceIdentity::of(&contents),
        mode: metadata.mode() & 0o7777,
        uid: metadata.uid(),
        gid: metadata.gid(),
    };
    // Include content, identity and metadata from the same pinned regular file.
    let current = serde_json::to_vec(&(
        &root,
        &parent,
        &note,
        &expected,
        metadata.mtime(),
        metadata.mtime_nsec(),
        metadata.ctime(),
        metadata.ctime_nsec(),
    ))
    .map_err(|_| UNAVAILABLE)?;
    Ok(Some(ObservedNote {
        file,
        source: contents,
        root,
        parent,
        note,
        expected,
        fingerprint: current,
    }))
}

fn observe_note_at(
    vault: &Vault,
    intent: &MoveIntent,
    endpoint: &MoveEndpoint,
) -> Result<Option<ObservedNote>, IntentError> {
    let Some(observed) = observe_file_at(vault, intent, endpoint)? else {
        return Ok(None);
    };
    if !intent
        .source_generation
        .as_ref()
        .is_some_and(|generation| generation.same_subject(&observed.note))
    {
        return Err(UNAVAILABLE);
    }
    Ok(Some(observed))
}

struct TrashedNote {
    observation: NoteTrashObservation,
    observed: ObservedNote,
    path: String,
}

fn current_note(
    lock: &DurablePermits,
    vault: &Vault,
    id: &str,
) -> Result<Option<TrashedNote>, IntentError> {
    let Some(claim) = lock.find(id) else {
        return Ok(None);
    };
    let parked = get(lock, claim)?;
    if parked.kind != Some(FileMoveKind::NoteTrash) {
        return Err(UNAVAILABLE);
    }
    let Some(observed) = observe_note_at(vault, &parked, &parked.destination)? else {
        return Ok(None);
    };
    let observation = NoteTrashObservation {
        operation_id: id.into(),
        original_path: parked.source.logical_path,
        revision: coordination::hash(&[
            b"trash-current-observation-v1",
            id.as_bytes(),
            &observed.fingerprint,
        ]),
    };
    Ok(Some(TrashedNote {
        observation,
        observed,
        path: parked.destination.logical_path,
    }))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTrashResidue {
    pub operation_id: String,
    pub original_path: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct NoteTrashResiduePage {
    pub entries: Vec<NoteTrashResidue>,
    pub complete: bool,
}

pub struct NoteTrashResidueScan {
    root: DirectoryId,
    directory: File,
    stamp: DirectoryStamp,
    stream: ReadDir,
    complete: bool,
}

/// Read-only discovery of slots which have no scoped placement claim yet.
pub fn begin_note_trash_residue(
    vault: &Vault,
) -> Result<Option<NoteTrashResidueScan>, IntentError> {
    let Some((directory, _)) = trash_directory(vault, false)? else {
        return Ok(None);
    };
    let root = observe_move(vault.root_descriptor())?;
    let stamp = DirectoryStamp::read(&directory)?;
    let stream = std::fs::read_dir(format!("/proc/self/fd/{}", directory.as_raw_fd()))?;
    Ok(Some(NoteTrashResidueScan {
        root,
        directory,
        stamp,
        stream,
        complete: false,
    }))
}

impl NoteTrashResidueScan {
    fn check_scope(&self, vault: &Vault) -> Result<(), IntentError> {
        let current = trash_directory(vault, false)?.ok_or(UNAVAILABLE)?.0;
        if !self
            .root
            .same_subject(&observe_move(vault.root_descriptor())?)
            || file_identity(&current.metadata()?) != file_identity(&self.directory.metadata()?)
        {
            return Err(UNAVAILABLE);
        }
        self.stamp.check(&current)?;
        Ok(())
    }

    pub fn advance(&mut self, vault: &Vault) -> Result<NoteTrashResiduePage, IntentError> {
        self.check_scope(vault)?;
        let lock = coordination::read_permit()?;
        let mut entries = Vec::new();
        if !self.complete {
            for _ in 0..RESIDUE_PAGE_WORK {
                let Some(entry) = self.stream.next() else {
                    self.complete = true;
                    break;
                };
                let entry = entry?.file_name();
                let Some(id) = entry.to_str().filter(|id| record::valid_id(id)) else {
                    continue;
                };
                if let Some((permit, claim)) = lock
                    .as_ref()
                    .and_then(|permit| permit.find(id).map(|claim| (permit, claim)))
                {
                    let active = get(permit, claim)?;
                    if active.kind == Some(FileMoveKind::NoteTrash)
                        && active.root.same_subject(&self.root)
                    {
                        continue;
                    }
                }
                let original_path = inspect_note_trash(vault, id)
                    .ok()
                    .flatten()
                    .map(|prepared| prepared.original_path);
                entries.push(NoteTrashResidue {
                    operation_id: id.into(),
                    original_path,
                });
            }
        }
        self.check_scope(vault)?;
        Ok(NoteTrashResiduePage {
            entries,
            complete: self.complete,
        })
    }
}

/// Observe a parked note under fresh vault authority, without granting writes.
pub fn observe_trashed_note(
    vault: &Vault,
    id: &str,
) -> Result<Option<NoteTrashObservation>, IntentError> {
    if !record::valid_id(id) {
        return Err(UNAVAILABLE);
    }
    let lock = coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    Ok(current_note(&lock, vault, id)?.map(|current| current.observation))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NoteTrashPlacement {
    InTrash,
    PayloadAbsent,
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingTrashedNote {
    pub operation_id: String,
    pub original_path: String,
    pub placement: NoteTrashPlacement,
    pub revision: Option<String>,
}

/// Read-only, bounded discovery from the protected move records. A missing
/// payload does not establish that the note was restored by this application.
pub fn pending_trashed_notes(vault: &Vault) -> Result<Vec<PendingTrashedNote>, IntentError> {
    use NoteTrashPlacement::{InTrash, PayloadAbsent, Unavailable};
    let lock = coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    let root = observe_move(vault.root_descriptor())?;
    let mut notes = Vec::new();
    for claim in &lock.claims {
        let intent = get(&lock, claim)?;
        if intent.kind != Some(FileMoveKind::NoteTrash) || !intent.root.same_subject(&root) {
            continue;
        }
        let (placement, revision) = match current_note(&lock, vault, &claim.id) {
            Ok(Some(note)) => (InTrash, Some(note.observation.revision)),
            Ok(None) => (PayloadAbsent, None),
            Err(_) => (Unavailable, None),
        };
        notes.push(PendingTrashedNote {
            operation_id: claim.id.clone(),
            original_path: intent.source.logical_path,
            placement,
            revision,
        });
    }
    notes.sort_by(|first, second| first.operation_id.cmp(&second.operation_id));
    Ok(notes)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingNoteRestore {
    pub operation_id: String,
    pub trash_id: String,
    pub destination_path: String,
    pub source: &'static str,
    pub destination: &'static str,
}

fn restore_placement(
    vault: &Vault,
    intent: &MoveIntent,
    trash_id: String,
) -> Result<PendingNoteRestore, IntentError> {
    let Inspection::ArmedUnconfirmed {
        intent,
        source,
        destination,
    } = intent.clone().inspect(vault)
    else {
        return Err(UNAVAILABLE);
    };
    Ok(PendingNoteRestore {
        operation_id: intent.operation_id,
        trash_id,
        destination_path: intent.destination.logical_path,
        source: source.label(),
        destination: destination.label(),
    })
}

/// Recover the chosen restore path and its current placement after a lost
/// reply. A matching location alone does not acknowledge the transfer.
pub fn pending_note_trash_restores(vault: &Vault) -> Result<Vec<PendingNoteRestore>, IntentError> {
    let lock = coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    let root = observe_move(vault.root_descriptor())?;
    let mut restorations = Vec::new();
    for claim in &lock.claims {
        let Some(intent) = discovered_restore(&lock, vault, claim, &root)? else {
            continue;
        };
        let Some(FileMoveKind::NoteRestore { slot, .. }) = &intent.kind else {
            return Err(UNAVAILABLE);
        };
        restorations.push(restore_placement(vault, &intent, slot.clone())?);
    }
    restorations.sort_by(|first, second| first.operation_id.cmp(&second.operation_id));
    if restorations
        .windows(2)
        .any(|entries| entries[0].operation_id == entries[1].operation_id)
    {
        return Err(UNAVAILABLE);
    }
    Ok(restorations)
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteRestoreObservation {
    pub operation_id: String,
    pub trash_id: String,
    pub destination_path: String,
    pub revision: String,
}

/// Observe the same restored inode at its reviewed destination under fresh vault authority.
/// The durable claims remain in place while the caller inspects the result.
pub fn observe_restored_note(
    vault: &Vault,
    operation: &str,
) -> Result<Option<NoteRestoreObservation>, IntentError> {
    if !record::valid_id(operation) {
        return Err(UNAVAILABLE);
    }
    let lock = coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    current_restore(&lock, vault, operation)
}

fn discovered_restore(
    lock: &DurablePermits,
    vault: &Vault,
    claim: &Claim,
    root: &DirectoryId,
) -> Result<Option<MoveIntent>, IntentError> {
    let intent = get(lock, claim)?;
    if claim.phase != "held" || !intent.root.same_subject(root) {
        return Ok(None);
    }
    match &intent.kind {
        Some(FileMoveKind::NoteRestore { .. }) => Ok(Some(intent)),
        Some(FileMoveKind::NoteTrash) => slot_restore(vault, &claim.id),
        _ => Ok(None),
    }
}

fn find_local_restore(
    lock: &DurablePermits,
    vault: &Vault,
    operation: &str,
) -> Result<Option<MoveIntent>, IntentError> {
    let root = observe_move(vault.root_descriptor())?;
    if let Some(claim) = lock.find(operation) {
        let known = get(lock, claim)?;
        if claim.phase != "held" || !known.root.same_subject(&root) {
            return Err(UNAVAILABLE);
        }
        return Ok(Some(known));
    }
    let mut matched = None;
    for claim in &lock.claims {
        if let Some(intent) = discovered_restore(lock, vault, claim, &root)?
            .filter(|intent| intent.operation_id == operation)
        {
            if matched.replace(intent).is_some() {
                return Err(UNAVAILABLE);
            }
        }
    }
    Ok(matched)
}

fn restore_claims(
    lock: &DurablePermits,
    vault: &Vault,
    operation: &str,
) -> Result<Option<(MoveIntent, String)>, IntentError> {
    let Some(restored) = find_local_restore(lock, vault, operation)? else {
        return Ok(None);
    };
    let Some(FileMoveKind::NoteRestore {
        slot,
        original_path,
    }) = &restored.kind
    else {
        return Err(UNAVAILABLE);
    };
    let old_claim = lock.find(slot).ok_or(UNAVAILABLE)?;
    let parked = get(lock, old_claim)?;
    if old_claim.phase != "held"
        || parked.kind != Some(FileMoveKind::NoteTrash)
        || !restored
            .root
            .same_subject(&observe_move(vault.root_descriptor())?)
        || !parked.root.same_subject(&restored.root)
        || parked.source.logical_path != *original_path
        || parked.destination.logical_path != restored.source.logical_path
        || !parked
            .destination
            .parent
            .same_subject(&restored.source.parent)
        || !parked
            .source_generation
            .as_ref()
            .zip(restored.source_generation.as_ref())
            .is_some_and(|(parked, restored)| parked.same_subject(restored))
    {
        return Err(UNAVAILABLE);
    }
    let slot = slot.clone();
    Ok(Some((restored, slot)))
}

fn current_restore(
    lock: &DurablePermits,
    vault: &Vault,
    operation: &str,
) -> Result<Option<NoteRestoreObservation>, IntentError> {
    let (restored, slot) = restore_claims(lock, vault, operation)?.ok_or(UNAVAILABLE)?;
    // Both names are resolved through the reviewed intent and current root.
    if restored
        .prepare_endpoint(vault, &restored.source)?
        .entry_exists()?
    {
        return Ok(None);
    }
    let placed = observe_note_at(vault, &restored, &restored.destination)?.ok_or(UNAVAILABLE)?;
    let revision = coordination::hash(&[
        b"trash-restored-observation-v1",
        operation.as_bytes(),
        slot.as_bytes(),
        restored.destination.logical_path.as_bytes(),
        &placed.fingerprint,
    ]);
    Ok(Some(NoteRestoreObservation {
        operation_id: operation.into(),
        trash_id: slot,
        destination_path: restored.destination.logical_path,
        revision,
    }))
}

const RESTORE_INTENT_DOMAIN: &[u8] = b"programmable-notes-vault-trash-restore-intent-v1";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RestoreIntentRecord {
    slot: DirectoryId,
    manifest: DirectoryId,
    record: DirectoryId,
    intent: MoveIntent,
}

fn link_slot_record(
    directory: &RelocationIntents,
    name: &str,
    encode: impl FnOnce(&File) -> Result<Vec<u8>, IntentError>,
) -> Result<File, IntentError> {
    let mut record = at(
        &directory.directory,
        ".",
        libc::O_TMPFILE | libc::O_RDWR,
        0o600,
    )?;
    record.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    record.write_all(&encode(&record)?)?;
    record.sync_all()?;
    let pinned =
        CString::new(format!("/proc/self/fd/{}", record.as_raw_fd())).map_err(|_| UNAVAILABLE)?;
    let name = CString::new(name).expect("Known private component");
    if unsafe {
        libc::linkat(
            libc::AT_FDCWD,
            pinned.as_ptr(),
            directory.directory.as_raw_fd(),
            name.as_ptr(),
            libc::AT_SYMLINK_FOLLOW,
        )
    } < 0
    {
        return Err(IntentError::Incomplete);
    }
    Ok(record)
}

fn publish_slot_record(
    directory: &RelocationIntents,
    name: &str,
    encode: impl FnOnce(&File) -> Result<Vec<u8>, IntentError>,
) -> Result<File, IntentError> {
    let record = link_slot_record(directory, name, encode)?;
    directory
        .directory
        .sync_all()
        .map_err(|_| IntentError::Incomplete)?;
    Ok(record)
}

fn load_slot_restore(
    directory: &RelocationIntents,
    custody: &Custody,
) -> Result<Option<(MoveIntent, File)>, IntentError> {
    let (bytes, entry) = match directory.read_private_record(RESTORE_INTENT) {
        Ok(record) => record,
        Err(IntentError::PrivateIo(preparation::Error::Io(error)))
            if error.kind() == ErrorKind::NotFound =>
        {
            return Ok(None);
        }
        Err(reason) => return Err(reason),
    };
    let envelope: Envelope<RestoreIntentRecord> =
        serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
    let stored = envelope.custody;
    let intent = &stored.intent;
    intent.validate()?;
    let Some(FileMoveKind::NoteRestore {
        slot,
        original_path,
    }) = &intent.kind
    else {
        return Err(UNAVAILABLE);
    };
    if !stored.slot.same_subject(&custody.slot)
        || !stored.manifest.same_subject(&custody.manifest)
        || !stored.record.same_subject(&regular(&entry, &custody.slot)?)
        || intent.operation_id == *slot
        || slot != &custody.intent.operation_id
        || original_path != &custody.intent.original_path
        || !intent.root.same_subject(&custody.intent.vault)
        || intent.destination.logical_path != custody.intent.original_path
        || !intent
            .destination
            .parent
            .same_subject(&custody.intent.parent)
        || !intent.source.parent.same_subject(&custody.slot)
        || intent.source.logical_path != private_payload_path(slot, original_path)?
        || !intent
            .source_generation
            .as_ref()
            .is_some_and(|note| note.same_subject(&custody.intent.note))
        || encode_record(RESTORE_INTENT_DOMAIN, &stored)? != bytes
    {
        return Err(UNAVAILABLE);
    }
    Ok(Some((stored.intent, entry)))
}

fn slot_restore(vault: &Vault, slot: &str) -> Result<Option<MoveIntent>, IntentError> {
    let (directory, custody) = read_slot(vault, slot)?.ok_or(UNAVAILABLE)?;
    Ok(load_slot_restore(&RelocationIntents { directory }, &custody)?.map(|(intent, _)| intent))
}

fn record_slot_restore(vault: &Vault, slot: &str, intent: &MoveIntent) -> Result<(), IntentError> {
    let (directory, custody) = read_slot(vault, slot)?.ok_or(UNAVAILABLE)?;
    if intent.destination.logical_path != custody.intent.original_path
        || !intent
            .destination
            .parent
            .same_subject(&custody.intent.parent)
    {
        return Err(UNAVAILABLE);
    }
    let directory = RelocationIntents { directory };
    let record = publish_slot_record(&directory, RESTORE_INTENT, |entry| {
        encode_record(
            RESTORE_INTENT_DOMAIN,
            &RestoreIntentRecord {
                slot: custody.slot.clone(),
                manifest: custody.manifest.clone(),
                record: regular(entry, &custody.slot)?,
                intent: intent.clone(),
            },
        )
    })?;
    let (stored, named) = load_slot_restore(&directory, &custody)
        .map_err(|_| IntentError::Incomplete)?
        .ok_or(IntentError::Incomplete)?;
    if stored != *intent
        || file_identity(&named.metadata().map_err(|_| IntentError::Incomplete)?)
            != file_identity(&record.metadata().map_err(|_| IntentError::Incomplete)?)
    {
        return Err(IntentError::Incomplete);
    }
    Ok(())
}

const RESTORE_REVIEW_DOMAIN: &[u8] = b"programmable-notes-vault-trash-restore-review-v1";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RestoreReview {
    slot: DirectoryId,
    manifest: DirectoryId,
    record: DirectoryId,
    observation: NoteRestoreObservation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recorded_boot: Option<String>,
}

fn review_boot_digest() -> Result<String, IntentError> {
    Ok(coordination::hash(&[
        b"trash-review-boot-v1",
        boot_id()?.as_bytes(),
    ]))
}

fn load_restore_review(
    directory: &RelocationIntents,
    slot: &Custody,
) -> Result<Option<(RestoreReview, File)>, IntentError> {
    let (bytes, file) = match directory.read_private_record(RESTORE_REVIEW) {
        Ok(record) => record,
        Err(IntentError::PrivateIo(preparation::Error::Io(error)))
            if error.kind() == ErrorKind::NotFound =>
        {
            return Ok(None);
        }
        Err(reason) => return Err(reason),
    };
    let stored: Envelope<RestoreReview> =
        serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
    let stored = stored.custody;
    if !stored.slot.same_subject(&slot.slot)
        || !stored.manifest.same_subject(&slot.manifest)
        || !stored.record.same_subject(&regular(&file, &slot.slot)?)
        || stored.recorded_boot.as_ref().is_some_and(|digest| {
            digest.len() != 64
                || !digest
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        || encode_record(RESTORE_REVIEW_DOMAIN, &stored)? != bytes
    {
        return Err(UNAVAILABLE);
    }
    Ok(Some((stored, file)))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RestoredFileObservation {
    pub destination_path: String,
    pub revision: String,
    pub source: String,
}

/// A new writer for one explicitly reviewed restore destination.
pub struct RestoredFileEditor {
    vault: Arc<()>,
    operation: String,
    revision: String,
}

pub fn open_restored_file(
    vault: &Vault,
    operation: &str,
    expected: &RestoredFileObservation,
) -> Result<RestoredFileEditor, IntentError> {
    if !record::valid_id(operation) {
        return Err(UNAVAILABLE);
    }
    let permits = crate::relocation::publication_permits()?;
    let lock = permits.durable().ok_or(UNAVAILABLE)?;
    let current = verified_restored_file(lock, vault, operation)?;
    if &current.observation != expected {
        return Err(Error::Conflict.into());
    }
    permits.check_restored_file(&current.file, &[&current.trash_id, operation])?;
    Ok(RestoredFileEditor {
        vault: vault.origin.clone(),
        operation: operation.into(),
        revision: current.observation.revision,
    })
}

impl RestoredFileEditor {
    pub fn save(
        &mut self,
        vault: &Vault,
        revision: &str,
        source: &str,
    ) -> Result<Saved, IntentError> {
        self.save_with_publication_hook(vault, revision, source, || {})
    }

    fn save_with_publication_hook(
        &mut self,
        vault: &Vault,
        revision: &str,
        source: &str,
        publication_ready: impl FnOnce(),
    ) -> Result<Saved, IntentError> {
        if !Arc::ptr_eq(&self.vault, &vault.origin) || self.revision != revision {
            return Err(Error::StaleRevision.into());
        }
        if source.len() > crate::MAX_SOURCE_BYTES {
            return Err(Error::Rejected("File exceeds 500 KB limit").into());
        }
        let permits = crate::relocation::reviewed_publication_permits()?;
        let lock = permits.durable().ok_or(UNAVAILABLE)?;
        let current = verified_restored_file(lock, vault, &self.operation)?;
        if current.observation.revision != self.revision {
            return Err(Error::Conflict.into());
        }
        let claims = [&current.trash_id, &self.operation].map(String::as_str);
        permits.check_restored_file(&current.file, &claims)?;
        let mut file = current.file;
        let mut committed = None;
        let durable = file.write_permitted_with(source, |staged| {
            let latest = verified_restored_file(lock, vault, &self.operation)
                .map_err(|_| Error::Conflict)?;
            if latest.observation.revision != self.revision {
                return Err(Error::Conflict);
            }
            permits.check_restored_file(&latest.file, &claims)?;
            committed = Some(staged.try_clone()?);
            publication_ready();
            Ok(())
        })?;
        let unconfirmed = || {
            Error::PublicationUncertain(std::io::Error::other(
                "The saved restore destination could not be verified",
            ))
        };
        let saved =
            verified_restored_file(lock, vault, &self.operation).map_err(|_| unconfirmed())?;
        let committed = committed.ok_or_else(unconfirmed)?;
        let committed_metadata = committed.metadata().map_err(|_| unconfirmed())?;
        if !file
            .snapshot
            .as_ref()
            .zip(saved.file.snapshot.as_ref())
            .is_some_and(|(written, observed)| written.matches(observed))
            || saved.file.snapshot.as_ref().is_none_or(|snapshot| {
                file_identity(&snapshot.metadata) != file_identity(&committed_metadata)
            })
        {
            return Err(unconfirmed().into());
        }
        self.revision = saved.observation.revision;
        Ok(Saved {
            revision: self.revision.clone(),
            durable,
        })
    }
}

/// Inspect the current file at the approved restore destination. Its revision
/// is a fresh read witness, distinct from the original restoration receipt.
pub fn inspect_restored_file(
    vault: &Vault,
    operation: &str,
) -> Result<RestoredFileObservation, IntentError> {
    if !record::valid_id(operation) {
        return Err(UNAVAILABLE);
    }
    let lock = coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    Ok(verified_restored_file(&lock, vault, operation)?.observation)
}

struct VerifiedRestoredFile {
    file: AuthorizedFile,
    observation: RestoredFileObservation,
    trash_id: String,
}

fn verified_restored_file(
    lock: &DurablePermits,
    vault: &Vault,
    operation: &str,
) -> Result<VerifiedRestoredFile, IntentError> {
    let (intent, slot) = restore_claims(lock, vault, operation)?.ok_or(UNAVAILABLE)?;
    let reviewed = reviewed_restore(vault, &intent, &slot)?.ok_or(UNAVAILABLE)?;
    if intent
        .prepare_endpoint(vault, &intent.source)?
        .entry_exists()?
    {
        return Err(UNAVAILABLE);
    }
    let current = observe_file_at(vault, &intent, &intent.destination)?.ok_or(UNAVAILABLE)?;
    Ok(VerifiedRestoredFile {
        file: current.file,
        observation: RestoredFileObservation {
            destination_path: intent.destination.logical_path,
            revision: coordination::hash(&[
                b"trash-restored-current-file-v1",
                operation.as_bytes(),
                reviewed.observation.revision.as_bytes(),
                &current.fingerprint,
            ]),
            source: current.source,
        },
        trash_id: slot,
    })
}

/// Re-read historical acknowledgement from its authenticated private record.
/// A later content change has its own current observation.
pub fn read_reviewed_restore(
    vault: &Vault,
    operation: &str,
) -> Result<Option<NoteRestoreObservation>, IntentError> {
    read_review_record(vault, operation).map(|review| review.map(|record| record.observation))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RestoreReviewBoot {
    UnknownOrigin,
    SameBoot,
    DifferentBoot,
}

/// Compare an authenticated review to the current kernel boot. This observation
/// conveys no retirement authority: the original holds remain in place.
pub fn compare_restore_review_boot(
    vault: &Vault,
    operation: &str,
) -> Result<Option<RestoreReviewBoot>, IntentError> {
    let Some(review) = read_review_record(vault, operation)? else {
        return Ok(None);
    };
    match review.recorded_boot {
        None => Ok(Some(RestoreReviewBoot::UnknownOrigin)),
        Some(boot) if boot == review_boot_digest()? => Ok(Some(RestoreReviewBoot::SameBoot)),
        Some(_) => Ok(Some(RestoreReviewBoot::DifferentBoot)),
    }
}

fn read_review_record(
    vault: &Vault,
    operation: &str,
) -> Result<Option<RestoreReview>, IntentError> {
    if !record::valid_id(operation) {
        return Err(UNAVAILABLE);
    }
    let lock = coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    let (intent, slot) = restore_claims(&lock, vault, operation)?.ok_or(UNAVAILABLE)?;
    reviewed_restore(vault, &intent, &slot)
}

fn reviewed_restore(
    vault: &Vault,
    intent: &MoveIntent,
    slot: &str,
) -> Result<Option<RestoreReview>, IntentError> {
    let (directory, custody) = read_slot(vault, slot)?.ok_or(UNAVAILABLE)?;
    let reader = RelocationIntents { directory };
    let Some((reviewed, _)) = load_restore_review(&reader, &custody)? else {
        return Ok(None);
    };
    if reviewed.observation.operation_id != intent.operation_id
        || reviewed.observation.trash_id != slot
        || reviewed.observation.destination_path != intent.destination.logical_path
    {
        return Err(UNAVAILABLE);
    }
    Ok(Some(reviewed))
}

/// Durably record the exact reviewed placement in the authenticated Trash slot.
/// The retained claims continue to protect ordinary write admission.
pub fn record_reviewed_restore(
    vault: &Vault,
    expected: &NoteRestoreObservation,
) -> Result<(), IntentError> {
    if !record::valid_id(&expected.operation_id) || !record::valid_id(&expected.trash_id) {
        return Err(UNAVAILABLE);
    }
    let lock = coordination::exclusive()?;
    if current_restore(&lock, vault, &expected.operation_id)?.as_ref() != Some(expected) {
        return Err(Error::StaleRevision.into());
    }
    let (directory, custody) = read_slot(vault, &expected.trash_id)?.ok_or(UNAVAILABLE)?;
    let directory = RelocationIntents { directory };
    if let Some((existing, record)) = load_restore_review(&directory, &custody)? {
        if existing.observation != *expected {
            return Err(UNAVAILABLE);
        }
        record.sync_all()?;
        directory.directory.sync_all()?;
        return Ok(());
    }

    let boot = review_boot_digest()?;
    let record = publish_slot_record(&directory, RESTORE_REVIEW, |entry| {
        encode_record(
            RESTORE_REVIEW_DOMAIN,
            &RestoreReview {
                slot: custody.slot.clone(),
                manifest: custody.manifest.clone(),
                record: regular(entry, &custody.slot)?,
                observation: expected.clone(),
                recorded_boot: Some(boot.clone()),
            },
        )
    })?;
    let (confirmed, placed) = load_restore_review(&directory, &custody)
        .map_err(|_| IntentError::Incomplete)?
        .ok_or(IntentError::Incomplete)?;
    if confirmed.observation != *expected
        || confirmed.recorded_boot.as_deref() != Some(boot.as_str())
        || file_identity(&placed.metadata().map_err(|_| IntentError::Incomplete)?)
            != file_identity(&record.metadata().map_err(|_| IntentError::Incomplete)?)
    {
        return Err(IntentError::Incomplete);
    }
    Ok(())
}

fn restore_binding(slot: &str, revision: &str, destination: &str, operation: &str) -> String {
    coordination::hash(&[
        b"trash-restore-binding-v1",
        slot.as_bytes(),
        revision.as_bytes(),
        destination.as_bytes(),
        operation.as_bytes(),
    ])
}

fn restore_intent(
    lock: &DurablePermits,
    vault: &Vault,
    slot: &str,
    revision: &str,
    destination: &str,
    operation: &str,
) -> Result<MoveIntent, IntentError> {
    note_path(destination)?;
    let current = current_note(lock, vault, slot)?.ok_or(UNAVAILABLE)?;
    if current.observation.revision != revision {
        return Err(Error::StaleRevision.into());
    }
    let target = vault.prepare_create(destination)?;
    if target.entry_exists()? {
        return Err(Error::Conflict.into());
    }
    for file in [&current.observed.file, &target] {
        // Bypass only the precise parked-note claim that was authenticated
        // above. Every other file claim and all folder claims still apply.
        lock.check_excluding(
            file.parent_descriptor(),
            file.endpoint()?,
            file.snapshot.as_ref().map(|snapshot| &snapshot.metadata),
            &[slot],
        )?;
    }
    let parent = observe_move(target.parent_descriptor())?;
    if !parent.persistent_volume() || parent.file.device != current.observed.parent.file.device {
        return Err(UNAVAILABLE);
    }
    Ok(MoveIntent {
        schema: 2,
        operation_id: operation.into(),
        root: current.observed.root,
        source: MoveEndpoint {
            logical_path: current.path,
            parent: current.observed.parent,
        },
        destination: MoveEndpoint {
            logical_path: destination.into(),
            parent,
        },
        expected: current.observed.expected,
        grant_binding: Some(restore_binding(slot, revision, destination, operation)),
        source_generation: Some(current.observed.note),
        kind: Some(FileMoveKind::NoteRestore {
            slot: slot.into(),
            original_path: current.observation.original_path,
        }),
    })
}

/// Restore the exact currently observed note to an explicitly chosen path.
/// The original endpoint can reuse its existing hold. A different endpoint
/// needs its own hold before dispatch, including an empty destination.
pub fn restore_trashed_note(
    vault: &Vault,
    slot: &str,
    revision: &str,
    destination: &str,
    operation: &str,
) -> NoteTrashOutcome {
    use NoteTrashOutcome::{Refused, Uncertain};
    if !record::valid_id(slot) || !record::valid_id(operation) || slot == operation {
        return Refused;
    }
    let Ok(lock) = coordination::exclusive() else {
        return Uncertain;
    };
    if lock.find(operation).is_some() || lock.folder(operation).is_some() {
        return Uncertain;
    }
    let Ok(None) = find_local_restore(&lock, vault, operation) else {
        return Uncertain;
    };
    let Some(parked) = lock.find(slot).filter(|claim| claim.phase == "held") else {
        return Refused;
    };
    let Ok(parked) = get(&lock, parked) else {
        return Uncertain;
    };
    let Ok(None) = slot_restore(vault, slot) else {
        return Uncertain;
    };
    let Ok(intent) = restore_intent(&lock, vault, slot, revision, destination, operation) else {
        return Refused;
    };
    if parked.source.logical_path != intent.destination.logical_path
        || !parked
            .source
            .parent
            .same_subject(&intent.destination.parent)
    {
        if lock.at_capacity() {
            return Refused;
        }
        return dispatch(&lock, vault, &intent);
    }
    // Both names and the original inode are already protected.
    if record_slot_restore(vault, slot, &intent).is_err() {
        return Uncertain;
    }
    if finish_rename(vault, &intent).is_ok_and(|placed| placed) {
        NoteTrashOutcome::Placed
    } else {
        Uncertain
    }
}

fn sync_recovered_restore(
    lock: &DurablePermits,
    vault: &Vault,
    intent: &MoveIntent,
    slot: &str,
) -> Result<(), IntentError> {
    if let Some(claim) = lock.find(&intent.operation_id) {
        lock.directory.sync_all()?;
        if get(lock, claim)? != *intent {
            return Err(UNAVAILABLE);
        }
        return Ok(());
    }

    let (directory, custody) = read_slot(vault, slot)?.ok_or(UNAVAILABLE)?;
    let directory = RelocationIntents { directory };
    let (stored, entry) = load_slot_restore(&directory, &custody)?.ok_or(UNAVAILABLE)?;
    if stored != *intent {
        return Err(UNAVAILABLE);
    }
    entry.sync_all()?;
    directory.directory.sync_all()?;
    let (stored, named) = load_slot_restore(&directory, &custody)?.ok_or(UNAVAILABLE)?;
    if stored != *intent || file_identity(&entry.metadata()?) != file_identity(&named.metadata()?) {
        return Err(UNAVAILABLE);
    }
    Ok(())
}

/// Explicitly resume the same durable attempt after inspecting its unplaced
/// source and destination. Both path protection and source revision still apply.
pub fn resume_trash_restore(
    vault: &Vault,
    expected: &PendingNoteRestore,
    observed: &NoteTrashObservation,
) -> NoteTrashOutcome {
    resume_trash_restore_with(vault, expected, observed, sync_recovered_restore)
}

fn resume_trash_restore_with(
    vault: &Vault,
    expected: &PendingNoteRestore,
    observed: &NoteTrashObservation,
    sync_record: impl FnOnce(&DurablePermits, &Vault, &MoveIntent, &str) -> Result<(), IntentError>,
) -> NoteTrashOutcome {
    use NoteTrashOutcome::{Placed, Refused, Uncertain};
    if expected.source != "matches"
        || expected.destination != "absent"
        || expected.trash_id != observed.operation_id
        || !record::valid_id(&expected.operation_id)
        || !record::valid_id(&expected.trash_id)
    {
        return Refused;
    }
    let Ok(lock) = coordination::exclusive() else {
        return Uncertain;
    };
    let Ok(Some((intent, slot))) = restore_claims(&lock, vault, &expected.operation_id) else {
        return Refused;
    };
    let Ok(Some(current)) = current_note(&lock, vault, &slot) else {
        return Refused;
    };
    if current.observation != *observed
        || intent.grant_binding.as_deref()
            != Some(
                restore_binding(
                    &slot,
                    &current.observation.revision,
                    &intent.destination.logical_path,
                    &intent.operation_id,
                )
                .as_str(),
            )
        || !restore_placement(vault, &intent, slot.clone())
            .is_ok_and(|placement| placement == *expected)
    {
        return Refused;
    }
    if sync_record(&lock, vault, &intent, &slot).is_ok()
        && finish_rename(vault, &intent).is_ok_and(|placed| placed)
    {
        Placed
    } else {
        Uncertain
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        io::Read,
        process::{Command, Stdio},
    };

    const CASE: &str =
        "relocation_intent::note_trash::tests::restore_intent_survives_exit_and_fences_pending_save";
    const TRASH: &str = "00000000000000000000000000000091";
    const RESTORE: &str = "00000000000000000000000000000092";
    const ORIGINAL: &str = "original.md";
    const ALTERNATE: &str = "alternate.md";
    const NESTED: &str = "nested/alternate.md";
    const SOURCE: &str = "\u{feff}# Trashed note\r\n";

    fn launch(root: &Path, role: &str, target: &str, stage: &str) -> std::process::ExitStatus {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", CASE, role, target, stage])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        write!(child.stdin.take().unwrap(), "{}", root.display()).unwrap();
        child.wait().unwrap()
    }

    #[test]
    fn restore_intent_survives_exit_and_fences_pending_save() {
        let args = std::env::args().collect::<Vec<_>>();
        let Some(role) = args
            .iter()
            .position(|value| matches!(value.as_str(), "restore-fixture" | "restore-persist"))
        else {
            for (target, stage) in [
                (ORIGINAL, "recorded"),
                (ORIGINAL, "placed"),
                (ALTERNATE, "recorded"),
                (ALTERNATE, "placed"),
                (ALTERNATE, "invalid-sidecar"),
                (NESTED, "detached-parent"),
                (NESTED, "hard-link"),
                (ORIGINAL, "competing-writers"),
                (ORIGINAL, "legacy-review"),
                (ORIGINAL, "different-review-boot"),
            ] {
                let root = std::env::temp_dir().join(format!(
                    "pn-interrupted-restore-{}",
                    crate::random_id().unwrap()
                ));
                fs::create_dir(&root).unwrap();
                assert!(launch(&root, "restore-fixture", target, stage).success());
            }
            return;
        };
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).unwrap();
        let root = Path::new(&input);
        let target = &args[role + 1];
        let stage = &args[role + 2];
        let renamed = matches!(
            stage.as_str(),
            "placed"
                | "detached-parent"
                | "hard-link"
                | "competing-writers"
                | "legacy-review"
                | "different-review-boot"
        );
        super::super::configure_file_moves(&root.join("coordinator")).unwrap();
        let vault_dir = root.join("vault");
        if args[role] == "restore-persist" {
            let vault = Vault::select_authorized(&vault_dir).unwrap();
            let observation = observe_trashed_note(&vault, TRASH).unwrap().unwrap();
            let permit = coordination::exclusive().unwrap();
            let intent = restore_intent(
                &permit,
                &vault,
                TRASH,
                &observation.revision,
                target,
                RESTORE,
            )
            .unwrap();
            let _lease = if stage == "invalid-sidecar"
                || (stage == "recorded" && target == ORIGINAL)
            {
                let (directory, custody) = read_slot(&vault, TRASH).unwrap().unwrap();
                Some(
                    link_slot_record(&RelocationIntents { directory }, RESTORE_INTENT, |entry| {
                        encode_record(
                            RESTORE_INTENT_DOMAIN,
                            &RestoreIntentRecord {
                                slot: custody.slot.clone(),
                                manifest: custody.manifest.clone(),
                                record: regular(entry, &custody.slot)?,
                                intent: intent.clone(),
                            },
                        )
                    })
                    .unwrap(),
                )
            } else if target == ORIGINAL {
                record_slot_restore(&vault, TRASH, &intent).unwrap();
                None
            } else if stage == "recorded" {
                let reader = RelocationIntents {
                    directory: permit.directory.try_clone().unwrap(),
                };
                let claim = Claim::from_intent(&intent);
                Some(
                    link_slot_record(&reader, &claim.name(), |entry| {
                        record::encode_active(&intent, &reader.directory, entry)
                    })
                    .unwrap(),
                )
            } else {
                let claim = Claim::from_intent(&intent);
                Some(publish(&permit, &claim, &intent).ok().unwrap())
            };
            if renamed {
                assert!(finish_rename(&vault, &intent).unwrap());
            }
            std::process::exit(75);
        }

        fs::create_dir(&vault_dir).unwrap();
        fs::create_dir(vault_dir.join("nested")).unwrap();
        let mut store = Store::default();
        let pending_save = store.prepare_save_as(&vault_dir.join(target)).unwrap();
        fs::write(vault_dir.join(ORIGINAL), SOURCE).unwrap();
        let inode = fs::metadata(vault_dir.join(ORIGINAL)).unwrap().ino();
        let vault = Vault::select_authorized(&vault_dir).unwrap();
        let note = store
            .open_vault(&vault, &[ORIGINAL.into()])
            .unwrap()
            .remove(0);
        prepare_note_trash(&store, &vault, &note.id, &note.revision, TRASH).unwrap();
        assert_eq!(
            place_prepared_note_trash(&store, &vault, &note.id, &note.revision, TRASH),
            NoteTrashOutcome::Placed
        );
        assert_eq!(
            launch(root, "restore-persist", target, stage).code(),
            Some(75)
        );
        let reopened = Vault::select_authorized(&vault_dir).unwrap();
        if stage == "invalid-sidecar" {
            assert!(pending_note_trash_restores(&reopened).is_err());
            assert!(observe_restored_note(&reopened, RESTORE).is_err());
            assert!(!vault_dir.join(target).exists());
            assert!(observe_trashed_note(&reopened, TRASH).unwrap().is_some());
            return;
        }
        let records = pending_note_trash_restores(&reopened).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].operation_id, RESTORE);
        assert_eq!(records[0].destination_path, *target);
        assert!(store
            .commit_save_as(pending_save, "Stale vacant destination")
            .is_err());
        if renamed {
            assert_eq!(records[0].source, "absent");
            assert_eq!(records[0].destination, "matches");
            let recovered = observe_restored_note(&reopened, RESTORE).unwrap().unwrap();
            let fixture_boot = match stage.as_str() {
                "legacy-review" => Some((None, RestoreReviewBoot::UnknownOrigin)),
                "different-review-boot" => {
                    Some((Some("0".repeat(64)), RestoreReviewBoot::DifferentBoot))
                }
                _ => None,
            };
            let expected_boot = if let Some((recorded_boot, result)) = fixture_boot {
                let (directory, custody) = read_slot(&reopened, TRASH).unwrap().unwrap();
                publish_slot_record(&RelocationIntents { directory }, RESTORE_REVIEW, |entry| {
                    encode_record(
                        RESTORE_REVIEW_DOMAIN,
                        &RestoreReview {
                            slot: custody.slot.clone(),
                            manifest: custody.manifest.clone(),
                            record: regular(entry, &custody.slot)?,
                            observation: recovered.clone(),
                            recorded_boot,
                        },
                    )
                })
                .unwrap();
                result
            } else {
                assert_eq!(
                    compare_restore_review_boot(&reopened, RESTORE).unwrap(),
                    None,
                );
                RestoreReviewBoot::SameBoot
            };
            record_reviewed_restore(&reopened, &recovered).unwrap();
            assert_eq!(
                compare_restore_review_boot(&reopened, RESTORE).unwrap(),
                Some(expected_boot),
            );
            assert_eq!(
                read_reviewed_restore(&reopened, RESTORE).unwrap(),
                Some(recovered)
            );
            let restored = vault_dir.join(target);
            assert_eq!(fs::read_to_string(&restored).unwrap(), SOURCE);
            assert_eq!(fs::metadata(&restored).unwrap().ino(), inode);
            if stage == "competing-writers" {
                race_reviewed_writers(&reopened, &restored);
                let permit = coordination::exclusive().unwrap();
                let (mut another, _) = restore_claims(&permit, &reopened, RESTORE)
                    .unwrap()
                    .unwrap();
                another.operation_id = crate::random_id().unwrap();
                let independent = Claim::from_intent(&another);
                let _lease = publish(&permit, &independent, &another).ok().unwrap();
                drop(permit);
                let current = inspect_restored_file(&reopened, RESTORE).unwrap();
                assert!(open_restored_file(&reopened, RESTORE, &current).is_err());
                assert_eq!(fs::read_to_string(&restored).unwrap(), "First valid save");
            }
            if stage == "hard-link" {
                let lock = coordination::read_permit().unwrap().unwrap();
                let (intent, _) = restore_claims(&lock, &reopened, RESTORE).unwrap().unwrap();
                fs::hard_link(&restored, vault_dir.join("additional-link.md")).unwrap();
                let read = std::cell::Cell::new(false);
                assert!(
                    observe_file_at_with(&reopened, &intent, &intent.destination, || {
                        read.set(true);
                    })
                    .is_err()
                );
                assert!(!read.get(), "An unauthorized linked payload was read");
            }
            if stage == "detached-parent" {
                let lock = coordination::read_permit().unwrap().unwrap();
                let (intent, _) = restore_claims(&lock, &reopened, RESTORE).unwrap().unwrap();
                let detached = vault_dir.join("detached");
                let parent = restored.parent().unwrap();
                assert!(
                    observe_file_at_with(&reopened, &intent, &intent.destination, || {
                        fs::rename(parent, &detached).unwrap();
                        fs::create_dir(parent).unwrap();
                        fs::write(&restored, "Substituted source").unwrap();
                    })
                    .is_err()
                );
                assert_eq!(fs::read_to_string(&restored).unwrap(), "Substituted source");
                assert_eq!(
                    fs::read_to_string(detached.join("alternate.md")).unwrap(),
                    SOURCE
                );
            }
            return;
        }
        assert_eq!(records[0].source, "matches");
        assert_eq!(records[0].destination, "absent");
        assert!(observe_restored_note(&reopened, RESTORE).unwrap().is_none());
        let parked = observe_trashed_note(&reopened, TRASH).unwrap().unwrap();
        assert_eq!(
            restore_trashed_note(&reopened, TRASH, &parked.revision, target, RESTORE),
            NoteTrashOutcome::Uncertain
        );
        assert!(!vault_dir.join(target).exists());
        let payload = vault_dir.join(private_payload_path(TRASH, ORIGINAL).unwrap());
        assert_eq!(fs::read_to_string(&payload).unwrap(), SOURCE);
        assert_eq!(fs::metadata(&payload).unwrap().ino(), inode);
        assert_eq!(
            resume_trash_restore_with(&reopened, &records[0], &parked, |_, _, _, _| {
                Err(IntentError::Incomplete)
            }),
            NoteTrashOutcome::Uncertain
        );
        assert!(payload.exists());
        assert!(!vault_dir.join(target).exists());

        let mut stale = parked.clone();
        stale.revision = "stale".into();
        assert_eq!(
            resume_trash_restore(&reopened, &records[0], &stale),
            NoteTrashOutcome::Refused
        );
        let occupant = vault_dir.join(target);
        fs::write(&occupant, "Independent destination").unwrap();
        assert_eq!(
            resume_trash_restore(&reopened, &records[0], &parked),
            NoteTrashOutcome::Refused
        );
        assert_eq!(
            fs::read_to_string(&occupant).unwrap(),
            "Independent destination"
        );
        fs::rename(occupant, vault_dir.join("retained-occupant.md")).unwrap();
        assert!(payload.exists());
        assert_eq!(
            resume_trash_restore(&reopened, &records[0], &parked),
            NoteTrashOutcome::Placed
        );
        assert!(!payload.exists());
        let restored = vault_dir.join(target);
        assert_eq!(fs::read_to_string(&restored).unwrap(), SOURCE);
        assert_eq!(fs::metadata(restored).unwrap().ino(), inode);
    }

    fn race_reviewed_writers(vault: &Vault, path: &Path) {
        use std::{sync::mpsc::channel, thread, time::Duration};
        let current = inspect_restored_file(vault, RESTORE).unwrap();
        let mut first = open_restored_file(vault, RESTORE, &current).unwrap();
        let mut second = open_restored_file(vault, RESTORE, &current).unwrap();
        let revision = &current.revision;
        thread::scope(|scope| {
            let (first_ready, first_boundary) = channel();
            let (release_first, wait_first) = channel();
            let one = scope.spawn(move || {
                first.save_with_publication_hook(vault, revision, "First valid save", || {
                    first_ready.send(()).unwrap();
                    wait_first.recv().unwrap();
                })
            });
            first_boundary.recv_timeout(Duration::from_secs(5)).unwrap();
            let (second_started, second_attempt) = channel();
            let (second_ready, second_boundary) = channel();
            let (release_second, wait_second) = channel();
            let two = scope.spawn(move || {
                second_started.send(()).unwrap();
                second.save_with_publication_hook(vault, revision, "Competing save", || {
                    second_ready.send(()).unwrap();
                    wait_second.recv().unwrap();
                })
            });
            second_attempt.recv_timeout(Duration::from_secs(5)).unwrap();
            let shared = second_boundary
                .recv_timeout(Duration::from_millis(300))
                .is_ok();
            release_first.send(()).unwrap();
            let first_result = one.join().unwrap();
            let _ = release_second.send(());
            let second_result = two.join().unwrap();
            assert!(first_result.unwrap().durable);
            assert!(!shared);
            assert!(matches!(
                second_result,
                Err(IntentError::Scope(Error::Conflict))
            ));
        });
        assert_eq!(fs::read_to_string(path).unwrap(), "First valid save");
    }
}
