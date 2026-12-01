//! Private vault-local note custody and the checked native move into Trash.
use super::{
    coordination::{self, Claim, DurablePermits},
    file_move::{finish_rename, get, publish, PublicationFailure},
    record::{self, FileMoveKind},
    ExpectedFile, Inspection, IntentError, MoveEndpoint, MoveIntent, RelocationIntents,
    MAX_RECORD_BYTES,
};
use crate::{
    directory_subject::{mount_id, observe_move, regular, DirectoryId},
    linux::AuthorizedFile,
    preparation::{self, at, create_file, file_identity, named_matches, private_directory},
    snapshots::SourceIdentity,
    vault::{validate_source_path, DirectoryStamp},
    Error, Store, Vault,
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
};

const PRIVATE_ROOT: &str = ".programmable-notes";
const TRASH: &str = "trash-v1";
const MANIFEST: &str = "intent.json";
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
    root: DirectoryId,
    parent: DirectoryId,
    note: DirectoryId,
    expected: ExpectedFile,
    fingerprint: Vec<u8>,
}

fn observe_note_at(
    vault: &Vault,
    intent: &MoveIntent,
    endpoint: &MoveEndpoint,
) -> Result<Option<ObservedNote>, IntentError> {
    let target = intent.prepare_endpoint(vault, endpoint)?;
    if !target.entry_exists()? {
        return Ok(None);
    }
    let (file, contents) = intent.read_endpoint(vault, endpoint)?;
    let snapshot = file.snapshot.as_ref().ok_or(Error::Conflict)?;
    let pinned = target.pin_observed_name(snapshot)?;
    let root = observe_move(vault.root_descriptor())?;
    let parent = observe_move(target.parent_descriptor())?;
    let note = regular(&pinned, &parent)?;
    if !intent.root.same_subject(&root)
        || !endpoint.parent.same_subject(&parent)
        || file.endpoint()? != target.endpoint()?
        || !intent
            .source_generation
            .as_ref()
            .is_some_and(|generation| generation.same_subject(&note))
    {
        return Err(UNAVAILABLE);
    }
    let metadata = &snapshot.metadata;
    let expected = ExpectedFile {
        identity: file_identity(metadata),
        contents: SourceIdentity::of(&contents),
        mode: metadata.mode() & 0o7777,
        uid: metadata.uid(),
        gid: metadata.gid(),
    };
    // Observe the current bytes of the same inode. A writer may have retained
    // its original descriptor after the note entered Trash.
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
        root,
        parent,
        note,
        expected,
        fingerprint: current,
    }))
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

/// Recover the chosen restore path and its current placement after a lost
/// reply. A matching location alone does not acknowledge the transfer.
pub fn pending_note_trash_restores(vault: &Vault) -> Result<Vec<PendingNoteRestore>, IntentError> {
    let lock = coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    let root = observe_move(vault.root_descriptor())?;
    let mut restorations = Vec::new();
    for claim in &lock.claims {
        let intent = get(&lock, claim)?;
        let Some(FileMoveKind::NoteRestore { slot, .. }) = &intent.kind else {
            continue;
        };
        if !intent.root.same_subject(&root) {
            continue;
        }
        let trash_id = slot.clone();
        let Inspection::ArmedUnconfirmed {
            intent,
            source,
            destination,
        } = intent.inspect(vault)
        else {
            return Err(UNAVAILABLE);
        };
        restorations.push(PendingNoteRestore {
            operation_id: intent.operation_id,
            trash_id,
            destination_path: intent.destination.logical_path,
            source: source.label(),
            destination: destination.label(),
        });
    }
    restorations.sort_by(|first, second| first.operation_id.cmp(&second.operation_id));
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

fn restore_claims(
    lock: &DurablePermits,
    vault: &Vault,
    operation: &str,
) -> Result<Option<(MoveIntent, String)>, IntentError> {
    let Some(claim) = lock.find(operation) else {
        return Ok(None);
    };
    let restored = get(lock, claim)?;
    let Some(FileMoveKind::NoteRestore {
        slot,
        original_path,
    }) = &restored.kind
    else {
        return Err(UNAVAILABLE);
    };
    let old_claim = lock.find(slot).ok_or(UNAVAILABLE)?;
    let parked = get(lock, old_claim)?;
    if claim.phase != "held"
        || old_claim.phase != "held"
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
    let Some((restored, slot)) = restore_claims(lock, vault, operation)? else {
        return Ok(None);
    };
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

const RESTORE_REVIEW_DOMAIN: &[u8] = b"programmable-notes-vault-trash-restore-review-v1";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RestoreReview {
    slot: DirectoryId,
    manifest: DirectoryId,
    record: DirectoryId,
    observation: NoteRestoreObservation,
}

fn load_restore_review(
    directory: &RelocationIntents,
    slot: &Custody,
) -> Result<Option<(NoteRestoreObservation, File)>, IntentError> {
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
        || encode_record(RESTORE_REVIEW_DOMAIN, &stored)? != bytes
    {
        return Err(UNAVAILABLE);
    }
    Ok(Some((stored.observation, file)))
}

/// Re-read historical acknowledgement from its authenticated private record.
/// A later content change has its own current observation.
pub fn read_reviewed_restore(
    vault: &Vault,
    operation: &str,
) -> Result<Option<NoteRestoreObservation>, IntentError> {
    if !record::valid_id(operation) {
        return Err(UNAVAILABLE);
    }
    let lock = coordination::read_permit()?.ok_or(UNAVAILABLE)?;
    let Some((intent, slot)) = restore_claims(&lock, vault, operation)? else {
        return Ok(None);
    };
    let (directory, custody) = read_slot(vault, &slot)?.ok_or(UNAVAILABLE)?;
    let reader = RelocationIntents { directory };
    let Some((reviewed, _)) = load_restore_review(&reader, &custody)? else {
        return Ok(None);
    };
    if reviewed.operation_id != operation
        || reviewed.trash_id != slot
        || reviewed.destination_path != intent.destination.logical_path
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
        if existing != *expected {
            return Err(UNAVAILABLE);
        }
        record.sync_all()?;
        directory.directory.sync_all()?;
        return Ok(());
    }

    // Only the complete, synced record can reach the fixed private name.
    let mut record = at(
        &directory.directory,
        ".",
        libc::O_TMPFILE | libc::O_RDWR,
        0o600,
    )?;
    record.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    let receipt = RestoreReview {
        slot: custody.slot.clone(),
        manifest: custody.manifest.clone(),
        record: regular(&record, &custody.slot)?,
        observation: expected.clone(),
    };
    record.write_all(&encode_record(RESTORE_REVIEW_DOMAIN, &receipt)?)?;
    record.sync_all()?;
    let pinned =
        CString::new(format!("/proc/self/fd/{}", record.as_raw_fd())).map_err(|_| UNAVAILABLE)?;
    let name = CString::new(RESTORE_REVIEW).expect("Known private component");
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
    directory
        .directory
        .sync_all()
        .map_err(|_| IntentError::Incomplete)?;
    let (confirmed, placed) = load_restore_review(&directory, &custody)
        .map_err(|_| IntentError::Incomplete)?
        .ok_or(IntentError::Incomplete)?;
    if confirmed != *expected
        || file_identity(&placed.metadata().map_err(|_| IntentError::Incomplete)?)
            != file_identity(&record.metadata().map_err(|_| IntentError::Incomplete)?)
    {
        return Err(IntentError::Incomplete);
    }
    Ok(())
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
            Some(slot),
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
        grant_binding: Some(coordination::hash(&[
            b"trash-restore-binding-v1",
            slot.as_bytes(),
            revision.as_bytes(),
            destination.as_bytes(),
            operation.as_bytes(),
        ])),
        source_generation: Some(current.observed.note),
        kind: Some(FileMoveKind::NoteRestore {
            slot: slot.into(),
            original_path: current.observation.original_path,
        }),
    })
}

/// Restore the exact currently observed note to an explicitly chosen path.
/// Both attempts remain protected until their delivery is acknowledged.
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
    if lock.at_capacity() {
        return Refused;
    }
    let Ok(intent) = restore_intent(&lock, vault, slot, revision, destination, operation) else {
        return Refused;
    };
    dispatch(&lock, vault, &intent)
}
