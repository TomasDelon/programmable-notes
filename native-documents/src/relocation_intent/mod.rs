//! Inactive relocation intent storage. Opening a journal requires an authorized
//! private directory with durable ancestors. Arming writes journal metadata only.
mod coordination;
mod file_move;
mod folder_claim;
pub use folder_claim::{
    inspect_vault_folder_claim, pending_vault_folder_moves, place_vault_folder, FolderMoveOutcome,
    PendingFolderMove, Placement as FolderPlacement,
};
#[cfg(test)]
mod folder_claim_tests;
mod folder_rebind;
pub use folder_rebind::{FolderRebindOutcome, ReboundFolderGrant};
mod note_trash;
pub use note_trash::{
    begin_note_trash_residue, compare_restore_review_boot, inspect_note_trash,
    inspect_restored_file, observe_restored_note, observe_trashed_note, open_restored_file,
    pending_note_trash_restores, pending_trashed_notes, place_prepared_note_trash,
    prepare_note_trash, read_reviewed_restore, record_reviewed_restore, restore_trashed_note,
    resume_trash_restore, NoteRestoreObservation, NoteTrashObservation, NoteTrashOutcome,
    NoteTrashPlacement, NoteTrashPreparation, NoteTrashResidue, NoteTrashResiduePage,
    NoteTrashResidueScan, PendingNoteRestore, PendingTrashedNote, RestoreReviewBoot,
    RestoredFileEditor, RestoredFileObservation,
};
mod inspection;
pub(crate) use coordination::{exclusive as reviewed_write_permit, read_permit, DurablePermits};
pub use file_move::{
    acknowledge_pending_vault_file_move, configure_file_moves, inspect_pending_vault_file_move,
    pending_vault_file_moves, FileMoveOutcome, PendingFileMove,
};
pub(crate) use file_move::{LiveDelivery, LiveMoveLease, RecoveryDelivery};
mod record;
#[cfg(test)]
mod tests;

use crate::{
    preparation::{
        self, at, create_file, file_identity, named_matches, names, private_directory, private_file,
    },
    Store, Vault,
};
pub use inspection::{EndpointObservation, Inspection};
pub use record::{ExpectedFile, MoveEndpoint, MoveIntent};
use std::{
    collections::HashSet,
    ffi::CString,
    fmt,
    fs::{File, Metadata, OpenOptions},
    io::{Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
};

pub const MAX_OPERATIONS: usize = 64;
// Both validated 4 KiB UTF-8 paths can expand sixfold when escaped in JSON.
pub const MAX_RECORD_BYTES: usize = 64 * 1024;
// Record count and per-record size independently bound total journal readback.
pub const MAX_JOURNAL_BYTES: usize = MAX_OPERATIONS * MAX_RECORD_BYTES;

#[derive(Debug)]
pub enum IntentError {
    Rejected(&'static str),
    Scope(crate::Error),
    PrivateIo(preparation::Error),
    Io(std::io::Error),
    /// A metadata mutation was attempted. Preserve all evidence and inspect.
    Incomplete,
}
impl fmt::Display for IntentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Rejected(reason) => f.write_str(reason),
            Self::Scope(error) => error.fmt(f),
            Self::PrivateIo(error) => error.fmt(f),
            Self::Io(error) => error.fmt(f),
            Self::Incomplete => f.write_str("Relocation preparation requires inspection"),
        }
    }
}
impl std::error::Error for IntentError {}
impl From<crate::Error> for IntentError {
    fn from(error: crate::Error) -> Self {
        Self::Scope(error)
    }
}
impl From<preparation::Error> for IntentError {
    fn from(error: preparation::Error) -> Self {
        Self::PrivateIo(error)
    }
}
impl From<std::io::Error> for IntentError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

pub struct RelocationIntents {
    // Reopening "." gives each cooperating writer its own open file description,
    // including callers that supplied cloned directory descriptors.
    directory: File,
}

enum Slot {
    Armed(Box<MoveIntent>),
    Preparing(String),
    Invalid(Option<String>),
}

fn same_stamp(a: &Metadata, b: &Metadata) -> bool {
    a.dev() == b.dev()
        && a.ino() == b.ino()
        && a.mode() == b.mode()
        && a.uid() == b.uid()
        && a.gid() == b.gid()
        && a.nlink() == b.nlink()
        && a.len() == b.len()
        && a.mtime() == b.mtime()
        && a.mtime_nsec() == b.mtime_nsec()
        && a.ctime() == b.ctime()
        && a.ctime_nsec() == b.ctime_nsec()
}

impl RelocationIntents {
    pub fn open(directory: File) -> Result<Self, IntentError> {
        private_directory(&directory.metadata()?)?;
        let directory = at(&directory, ".", libc::O_DIRECTORY | libc::O_RDONLY, 0)?;
        // SAFETY: live independently opened directory. The lock is released on drop.
        if unsafe { libc::flock(directory.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        private_directory(&directory.metadata()?)?;
        Ok(Self { directory })
    }

    /// Capture a checked observation of a clean native grant. The caller remains
    /// responsible for canonical session/draft retention before an eventual move.
    pub fn arm(
        &mut self,
        store: &Store,
        vault: &Vault,
        grant_id: &str,
        revision: &str,
        destination: &str,
        operation_id: &str,
    ) -> Result<MoveIntent, IntentError> {
        let intent =
            MoveIntent::capture(store, vault, grant_id, revision, destination, operation_id)?;
        let (slots, stamp) = self.scan()?;
        if slots.len() >= MAX_OPERATIONS {
            return Err(IntentError::Rejected("Relocation journal capacity reached"));
        }
        for slot in slots {
            match slot {
                Slot::Armed(record) if record.operation_id == operation_id => {
                    return Err(IntentError::Rejected(
                        "Relocation operation ID already used",
                    ))
                }
                Slot::Armed(record) if record.overlaps(&intent) => {
                    return Err(IntentError::Rejected(
                        "Inspect the overlapping relocation intent",
                    ))
                }
                Slot::Armed(_) => {}
                _ => {
                    return Err(IntentError::Rejected(
                        "Incomplete or unknown relocation record",
                    ))
                }
            }
        }
        // Reserve a full maximum-size slot before the first metadata mutation.
        // No partial record is overwritten, removed, or silently completed.
        if !same_stamp(&stamp, &self.directory.metadata()?) {
            return Err(IntentError::Rejected("Relocation journal changed"));
        }
        self.stage(&intent).map_err(|_| IntentError::Incomplete)?;
        Ok(intent)
    }

    fn stage(&self, intent: &MoveIntent) -> Result<(), IntentError> {
        let staging = format!("{}.preparing", intent.operation_id);
        let armed = format!("{}.armed", intent.operation_id);
        let mut file = create_file(&self.directory, &staging)?;
        let bytes = record::encode(
            intent,
            file_identity(&self.directory.metadata()?),
            file_identity(&file.metadata()?),
        )?;
        file.write_all(&bytes)?;
        #[cfg(test)]
        tests::interrupt_at("record-written")?;
        file.sync_all()?;
        self.directory.sync_all()?;
        #[cfg(test)]
        tests::interrupt_at("prepared")?;
        if self.read_record(&staging, &intent.operation_id)? != *intent {
            return Err(IntentError::Incomplete);
        }
        named_matches(&self.directory, &staging, &file)?;
        let old = CString::new(staging.as_str()).map_err(|_| IntentError::Incomplete)?;
        let new = CString::new(armed.as_str()).map_err(|_| IntentError::Incomplete)?;
        let dirfd = self.directory.as_raw_fd();
        // SAFETY: both names are fixed private-journal entries within the live
        // directory descriptor. This never names or moves a vault document.
        let result = unsafe {
            libc::renameat2(
                dirfd,
                old.as_ptr(),
                dirfd,
                new.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        if result < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        #[cfg(test)]
        tests::interrupt_at("renamed-before-sync")?;
        self.directory.sync_all()?;
        #[cfg(test)]
        tests::interrupt_at("armed")?;
        private_directory(&self.directory.metadata()?)?;
        named_matches(&self.directory, &armed, &file)?;
        if self.read_record(&armed, &intent.operation_id)? != *intent {
            return Err(IntentError::Incomplete);
        }
        Ok(())
    }

    fn read_record(&self, name: &str, id: &str) -> Result<MoveIntent, IntentError> {
        let (bytes, reader) = self.read_private_record(name)?;
        record::decode(
            &bytes,
            id,
            file_identity(&self.directory.metadata()?),
            file_identity(&reader.metadata()?),
        )
    }
    fn read_private_record(&self, name: &str) -> Result<(Vec<u8>, File), IntentError> {
        let pinned = at(&self.directory, name, libc::O_PATH, 0)?;
        let before = pinned.metadata()?;
        private_file(&before, MAX_RECORD_BYTES)?;
        named_matches(&self.directory, name, &pinned)?;
        // Only reopen a verified private regular inode for reading. An arbitrary
        // entry in the journal cannot cause a special file to be opened for I/O.
        let mut reader = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_CLOEXEC | libc::O_NONBLOCK)
            .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
        let mut bytes = Vec::with_capacity(before.len() as usize);
        Read::by_ref(&mut reader)
            .take(before.len() + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 != before.len() || !same_stamp(&before, &reader.metadata()?) {
            return Err(IntentError::Rejected("Relocation record changed"));
        }
        named_matches(&self.directory, name, &pinned)?;
        Ok((bytes, reader))
    }

    fn scan(&self) -> Result<(Vec<Slot>, Metadata), IntentError> {
        let before = self.directory.metadata()?;
        private_directory(&before)?;
        let entries = names(&self.directory, MAX_OPERATIONS)?;
        let mut seen = HashSet::new();
        let mut duplicate = HashSet::new();
        for name in &entries {
            if let Some((id, extension)) = name.rsplit_once('.') {
                if record::valid_id(id)
                    && matches!(extension, "preparing" | "armed")
                    && !seen.insert(id)
                {
                    duplicate.insert(id);
                }
            }
        }
        let mut rows = Vec::with_capacity(entries.len());
        for name in &entries {
            let slot = match name.rsplit_once('.') {
                Some((id, _)) if record::valid_id(id) && duplicate.contains(id) => {
                    Slot::Invalid(Some(id.into()))
                }
                Some((id, "preparing")) if record::valid_id(id) => {
                    if at(&self.directory, name, libc::O_PATH, 0)
                        .and_then(|file| private_file(&file.metadata()?, MAX_RECORD_BYTES))
                        .is_ok()
                    {
                        Slot::Preparing(id.into())
                    } else {
                        Slot::Invalid(Some(id.into()))
                    }
                }
                Some((id, "armed")) if record::valid_id(id) => match self.read_record(name, id) {
                    Ok(record) => Slot::Armed(Box::new(record)),
                    Err(_) => Slot::Invalid(Some(id.into())),
                },
                _ => Slot::Invalid(None),
            };
            rows.push(slot);
        }
        if !same_stamp(&before, &self.directory.metadata()?) {
            return Err(IntentError::Rejected(
                "Relocation journal changed during inspection",
            ));
        }
        Ok((rows, before))
    }

    /// Requires a currently authorized vault. Records never reauthorize an old
    /// grant, establish who moved a name, or permit retrying a previous operation.
    pub fn inspect(&self, vault: &Vault) -> Result<Vec<Inspection>, IntentError> {
        let (slots, _) = self.scan()?;
        Ok(slots
            .into_iter()
            .map(|slot| match slot {
                Slot::Armed(record) => record.inspect(vault),
                Slot::Preparing(operation_id) => Inspection::Preparing { operation_id },
                Slot::Invalid(operation_id) => Inspection::Invalid { operation_id },
            })
            .collect())
    }
}
