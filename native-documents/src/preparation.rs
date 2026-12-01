//! Inactive pre-publication copies. No original-file I/O or publication authority.
//! The caller owns authorization and durability of the supplied root/ancestors.
use crate::snapshots::SourceIdentity;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::{CStr, CString},
    fmt,
    fs::{File, Metadata, Permissions},
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd, IntoRawFd},
        unix::fs::{MetadataExt, PermissionsExt},
    },
    path::Path,
};

pub const MAX_OPERATIONS: usize = 64;
pub const MAX_APP_BYTES: usize = 8 * 1024 * 1024;
/// Conservative reservation before mutation; may leave capacity unused. Not OS reservation.
pub const MAX_INTENT_BYTES: usize = 4096;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileIdentity {
    pub device: u64,
    pub inode: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OriginalIdentity {
    pub file: FileIdentity,
    pub source: SourceIdentity,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparationInput {
    pub operation_id: String,
    pub target_name: String,
    pub expected_parent: FileIdentity,
    pub expected_original: OriginalIdentity,
    pub base: String,
    pub local: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PreparationObligation {
    RetainCopiesPublicationUnconfirmed,
}

/// Observed private staging identities, never grants or protection against inode reuse.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StagingIdentity {
    pub journal: FileIdentity,
    pub operation: FileIdentity,
    pub intent: FileIdentity,
    pub base: FileIdentity,
    pub local: FileIdentity,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparationIntent {
    pub schema: u32,
    pub operation_id: String,
    pub target_name: String,
    pub parent: FileIdentity,
    pub expected_original: OriginalIdentity,
    pub base: SourceIdentity,
    pub local: SourceIdentity,
    pub obligation: PreparationObligation,
    pub staging: StagingIdentity,
}

/// Retained preparation data only; never a write grant, revision or Saved receipt.
#[derive(Debug)]
pub struct Prepared {
    intent: PreparationIntent,
    base: String,
    local: String,
}
impl Prepared {
    pub fn intent(&self) -> &PreparationIntent {
        &self.intent
    }
    pub fn base(&self) -> &str {
        &self.base
    }
    pub fn local(&self) -> &str {
        &self.local
    }
}

/// Readback after restart cannot establish a prior acknowledgement or authorize replay.
#[derive(Debug)]
pub enum Inspection {
    CopiesVerifiedUnconfirmed {
        intent: Box<PreparationIntent>,
        base: String,
        local: String,
    },
    IncompleteOrUnknown {
        recognized_operation_id: Option<String>,
    },
}

#[derive(Debug)]
pub enum Error {
    Rejected(&'static str),
    Io(std::io::Error),
    /// Partial staging/sync/readback failed. Preserve all evidence, never retry implicitly.
    Incomplete,
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Rejected(reason) => f.write_str(reason),
            Self::Io(error) => write!(f, "Preparation I/O failed: {error}"),
            Self::Incomplete => f.write_str("Preparation incomplete; retain all evidence"),
        }
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

/// Already-authorized private owned0700 directory; ancestor durability is the caller's prerequisite.
/// The independently opened .lock serializes cooperating app writers, not other owner processes.
#[derive(Debug)]
pub struct PreparationStore {
    directory: File,
    root_identity: FileIdentity,
    lock: File,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IntentRecord {
    intent: PreparationIntent,
    checksum: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp {
    identity: FileIdentity,
    mode: u32,
    uid: u32,
    gid: u32,
    links: u64,
    bytes: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}
impl Stamp {
    fn of(m: &Metadata) -> Self {
        Self {
            identity: file_identity(m),
            mode: m.mode(),
            uid: m.uid(),
            gid: m.gid(),
            links: m.nlink(),
            bytes: m.len(),
            modified: (m.mtime(), m.mtime_nsec()),
            changed: (m.ctime(), m.ctime_nsec()),
        }
    }
}
struct Scan {
    records: Vec<Inspection>,
    bytes: usize,
    root_stamp: Stamp,
}

impl Drop for PreparationStore {
    fn drop(&mut self) {
        // A fork can retain this open file description until exec. Release
        // ownership when the Store ends instead of waiting for that child.
        let _ = self.lock.unlock();
    }
}

impl PreparationStore {
    pub fn open(directory: File) -> Result<Self, Error> {
        let root = directory.metadata()?;
        private_directory(&root)?;
        let flags = unsafe { libc::fcntl(directory.as_raw_fd(), libc::F_GETFL) };
        if flags < 0 || flags & libc::O_PATH != 0 {
            return Err(Error::Rejected(
                "Journal needs a sync-capable directory descriptor",
            ));
        }
        let lock = match at(
            &directory,
            ".lock",
            libc::O_RDWR | libc::O_CREAT | libc::O_EXCL,
            0o600,
        ) {
            Ok(lock) => {
                lock.set_permissions(Permissions::from_mode(0o600))?;
                lock
            }
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                at(&directory, ".lock", libc::O_RDWR, 0)?
            }
            Err(error) => return Err(error),
        };
        private_file(&lock.metadata()?, 0)?;
        named_matches(&directory, ".lock", &lock)?;
        syscall(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) })?;
        let store = Self {
            directory,
            root_identity: file_identity(&root),
            lock,
        };
        store.guard()?;
        Ok(store)
    }

    fn guard(&self) -> Result<(), Error> {
        let root = self.directory.metadata()?;
        private_directory(&root)?;
        if file_identity(&root) != self.root_identity {
            return Err(Error::Rejected("Journal identity changed"));
        }
        private_file(&self.lock.metadata()?, 0)?;
        named_matches(&self.directory, ".lock", &self.lock)
    }

    /// No original is opened. MAX_INTENT_BYTES is conservatively reserved in full,
    /// in addition to exact base/local byte counts; unused header capacity is not promised.
    pub fn prepare(&mut self, parent: &File, input: PreparationInput) -> Result<Prepared, Error> {
        self.guard()?;
        let parent_id = checked_parent(parent)?;
        validate_input(&input)?;
        if parent_id != input.expected_parent || parent_id.device != self.root_identity.device {
            return Err(Error::Rejected(
                "Target parent binding or filesystem changed",
            ));
        }
        let scan = self.scan()?;
        if scan
            .records
            .iter()
            .any(|entry| matches!(entry, Inspection::IncompleteOrUnknown { .. }))
        {
            return Err(Error::Rejected(
                "Unknown or incomplete preparation evidence",
            ));
        }
        if scan.records.iter().any(|entry| matches!(entry,
            Inspection::CopiesVerifiedUnconfirmed { intent, .. } if intent.operation_id == input.operation_id)) {
            return Err(Error::Rejected("Preparation identity already exists; never retry implicitly"));
        }
        let reserve = MAX_INTENT_BYTES
            .checked_add(input.base.len())
            .and_then(|size| size.checked_add(input.local.len()))
            .ok_or(Error::Rejected("Preparation capacity exceeded"))?;
        if scan.records.len() >= MAX_OPERATIONS
            || scan
                .bytes
                .checked_add(reserve)
                .is_none_or(|size| size > MAX_APP_BYTES)
        {
            return Err(Error::Rejected("Preparation capacity exceeded"));
        }
        self.guard()?;
        if Stamp::of(&self.directory.metadata()?) != scan.root_stamp
            || checked_parent(parent)? != parent_id
        {
            return Err(Error::Rejected("Preparation scope changed before staging"));
        }
        let operation_name = format!("op-{}", input.operation_id);
        let name = c_name(&operation_name)?;
        // First mutation is attempted only after full validation/scan/reservation.
        // An error (including I/O failure) cannot prove that mkdir changed nothing.
        create_operation_directory(&self.directory, &name).map_err(|_| Error::Incomplete)?;
        // From this point, every failure retains partial artifacts. None establishes non-publication
        // for a future publisher; this packet never attempts any publication in the first place.
        self.stage(parent, parent_id, &operation_name, input)
            .map_err(|_| Error::Incomplete)
    }

    fn stage(
        &self,
        parent: &File,
        parent_id: FileIdentity,
        name: &str,
        input: PreparationInput,
    ) -> Result<Prepared, Error> {
        checkpoint(FaultPoint::AfterOperationCreate)?;
        let operation = at(&self.directory, name, libc::O_RDONLY | libc::O_DIRECTORY, 0)?;
        operation.set_permissions(Permissions::from_mode(0o700))?;
        private_directory(&operation.metadata()?)?;
        named_matches(&self.directory, name, &operation)?;
        let mut intent_file = create_file(&operation, "intent")?;
        let mut base = create_file(&operation, "base")?;
        let mut local = create_file(&operation, "local")?;
        let intent = PreparationIntent {
            schema: 1,
            operation_id: input.operation_id.clone(),
            target_name: input.target_name.clone(),
            parent: parent_id,
            expected_original: input.expected_original.clone(),
            base: SourceIdentity::of(&input.base),
            local: SourceIdentity::of(&input.local),
            obligation: PreparationObligation::RetainCopiesPublicationUnconfirmed,
            staging: StagingIdentity {
                journal: self.root_identity,
                operation: file_identity(&operation.metadata()?),
                intent: file_identity(&intent_file.metadata()?),
                base: file_identity(&base.metadata()?),
                local: file_identity(&local.metadata()?),
            },
        };
        let record = IntentRecord {
            checksum: intent_checksum(&intent)?,
            intent,
        };
        let encoded =
            serde_json::to_vec(&record).map_err(|_| Error::Rejected("Intent encoding failed"))?;
        if encoded.len() > MAX_INTENT_BYTES {
            return Err(Error::Rejected("Intent exceeds bound"));
        }
        checkpoint(FaultPoint::BeforeBaseWrite)?;
        base.write_all(input.base.as_bytes())?;
        checkpoint(FaultPoint::AfterBaseWrite)?;
        base.sync_all()?;
        checkpoint(FaultPoint::AfterBaseSync)?;
        checkpoint(FaultPoint::BeforeLocalWrite)?;
        local.write_all(input.local.as_bytes())?;
        checkpoint(FaultPoint::AfterLocalWrite)?;
        local.sync_all()?;
        checkpoint(FaultPoint::AfterLocalSync)?;
        checkpoint(FaultPoint::BeforeIntentWrite)?;
        intent_file.write_all(&encoded)?;
        checkpoint(FaultPoint::AfterIntentWrite)?;
        intent_file.sync_all()?;
        checkpoint(FaultPoint::AfterIntentSync)?;
        operation.sync_all()?;
        checkpoint(FaultPoint::AfterOperationSync)?;
        self.directory.sync_all()?;
        checkpoint(FaultPoint::AfterRootSync)?;
        self.guard()?;
        if checked_parent(parent)? != parent_id {
            return Err(Error::Rejected("Parent binding changed"));
        }
        // Reconstruct only bounded private copies, exactly as restart inspection does.
        let scan = self.scan()?;
        if scan
            .records
            .iter()
            .any(|entry| matches!(entry, Inspection::IncompleteOrUnknown { .. }))
        {
            return Err(Error::Rejected("Journal changed during preparation"));
        }
        let verified = scan
            .records
            .into_iter()
            .find_map(|entry| match entry {
                Inspection::CopiesVerifiedUnconfirmed {
                    intent,
                    base,
                    local,
                } if intent.operation_id == input.operation_id => Some((intent, base, local)),
                _ => None,
            })
            .ok_or(Error::Rejected("Preparation vanished during readback"))?;
        if *verified.0 != record.intent || verified.1 != input.base || verified.2 != input.local {
            return Err(Error::Rejected("Preparation readback mismatch"));
        }
        if checked_parent(parent)? != parent_id {
            return Err(Error::Rejected("Parent binding changed after readback"));
        }
        checkpoint(FaultPoint::AfterReadback)?;
        Ok(Prepared {
            intent: *verified.0,
            base: verified.1,
            local: verified.2,
        })
    }

    /// Even complete verified copies remain unconfirmed historical preparation,
    /// never a Saved result or a capability to reauthorize/replay a target write.
    pub fn inspect(&self) -> Result<Vec<Inspection>, Error> {
        Ok(self.scan()?.records)
    }

    fn scan(&self) -> Result<Scan, Error> {
        self.guard()?;
        let root_stamp = Stamp::of(&self.directory.metadata()?);
        let names = names(&self.directory, MAX_OPERATIONS + 1)?;
        let mut remaining = MAX_APP_BYTES;
        let mut records = Vec::new();
        for name in names {
            if name == ".lock" {
                continue;
            }
            let id = name
                .strip_prefix("op-")
                .filter(|id| valid_hex(id, 32))
                .map(str::to_owned);
            let record = if let Some(id) = &id {
                self.read_operation(&name, id, &mut remaining).ok()
            } else {
                None
            };
            records.push(record.unwrap_or(Inspection::IncompleteOrUnknown {
                recognized_operation_id: id,
            }));
        }
        self.guard()?;
        if Stamp::of(&self.directory.metadata()?) != root_stamp {
            return Err(Error::Rejected("Journal changed while scanning"));
        }
        Ok(Scan {
            records,
            bytes: MAX_APP_BYTES - remaining,
            root_stamp,
        })
    }

    fn read_operation(
        &self,
        name: &str,
        id: &str,
        remaining: &mut usize,
    ) -> Result<Inspection, Error> {
        let operation = at(&self.directory, name, libc::O_RDONLY | libc::O_DIRECTORY, 0)?;
        private_directory(&operation.metadata()?)?;
        named_matches(&self.directory, name, &operation)?;
        let stamp = Stamp::of(&operation.metadata()?);
        if stamp.identity.device != self.root_identity.device
            || names(&operation, 3)?
                .iter()
                .map(String::as_str)
                .ne(["base", "intent", "local"])
        {
            return Err(Error::Rejected("Incomplete operation directory"));
        }
        let (encoded, intent_file, intent_stamp) =
            read_file(&operation, "intent", MAX_INTENT_BYTES, remaining)?;
        let record: IntentRecord =
            serde_json::from_slice(&encoded).map_err(|_| Error::Rejected("Invalid intent"))?;
        if record.checksum != intent_checksum(&record.intent)? || !valid_intent(&record.intent) {
            return Err(Error::Rejected("Intent checksum/schema mismatch"));
        }
        let intent = record.intent;
        if intent.operation_id != id
            || intent.staging.journal != self.root_identity
            || intent.staging.operation != stamp.identity
            || intent.staging.intent != intent_stamp.identity
        {
            return Err(Error::Rejected("Staging identity mismatch"));
        }
        let (base, base_file, base_stamp) =
            read_file(&operation, "base", crate::MAX_SOURCE_BYTES, remaining)?;
        let (local, local_file, local_stamp) =
            read_file(&operation, "local", crate::MAX_SOURCE_BYTES, remaining)?;
        let base = String::from_utf8(base).map_err(|_| Error::Rejected("Invalid base UTF-8"))?;
        let local = String::from_utf8(local).map_err(|_| Error::Rejected("Invalid local UTF-8"))?;
        #[cfg(test)]
        run_readback_mutation();
        if base_stamp.identity != intent.staging.base
            || local_stamp.identity != intent.staging.local
            || SourceIdentity::of(&base) != intent.base
            || SourceIdentity::of(&local) != intent.local
        {
            return Err(Error::Rejected("Retained copies changed"));
        }
        for (entry, file, expected) in [
            ("intent", &intent_file, &intent_stamp),
            ("base", &base_file, &base_stamp),
            ("local", &local_file, &local_stamp),
        ] {
            named_matches(&operation, entry, file)?;
            if Stamp::of(&file.metadata()?) != *expected {
                return Err(Error::Rejected(
                    "Private copy changed during combined readback",
                ));
            }
        }
        named_matches(&self.directory, name, &operation)?;
        if Stamp::of(&operation.metadata()?) != stamp {
            return Err(Error::Rejected("Operation changed while reading"));
        }
        Ok(Inspection::CopiesVerifiedUnconfirmed {
            intent: Box::new(intent),
            base,
            local,
        })
    }
}

fn valid_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
fn valid_target(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name
            .chars()
            .any(|c| c == '/' || c == '\\' || c.is_control())
        && Path::new(name)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(crate::supported_source_extension)
}
fn validate_input(input: &PreparationInput) -> Result<(), Error> {
    if !valid_hex(&input.operation_id, 32)
        || !valid_target(&input.target_name)
        || input.expected_parent.inode == 0
        || input.expected_original.file.inode == 0
        || input.expected_original.file.device != input.expected_parent.device
        || !input.expected_original.source.valid()
        || input.base.len() > crate::MAX_SOURCE_BYTES
        || input.local.len() > crate::MAX_SOURCE_BYTES
        || SourceIdentity::of(&input.base) != input.expected_original.source
    {
        return Err(Error::Rejected("Invalid preparation input"));
    }
    Ok(())
}
fn valid_intent(intent: &PreparationIntent) -> bool {
    let ids = [
        &intent.staging.journal,
        &intent.staging.operation,
        &intent.staging.intent,
        &intent.staging.base,
        &intent.staging.local,
    ];
    intent.schema == 1
        && valid_hex(&intent.operation_id, 32)
        && valid_target(&intent.target_name)
        && intent.parent.inode != 0
        && intent.expected_original.file.inode != 0
        && intent.parent.device == intent.staging.journal.device
        && intent.expected_original.file.device == intent.parent.device
        && intent.base.valid()
        && intent.local.valid()
        && intent.expected_original.source == intent.base
        && ids
            .iter()
            .all(|id| id.inode != 0 && id.device == intent.parent.device)
        && intent.staging.intent != intent.staging.base
        && intent.staging.intent != intent.staging.local
        && intent.staging.base != intent.staging.local
}
fn intent_checksum(intent: &PreparationIntent) -> Result<String, Error> {
    let encoded =
        serde_json::to_vec(intent).map_err(|_| Error::Rejected("Intent encoding failed"))?;
    if encoded.len() > MAX_INTENT_BYTES {
        return Err(Error::Rejected("Intent exceeds bound"));
    }
    let mut digest = Sha256::new();
    digest.update(b"programmable-notes:preparation-v1\0");
    digest.update(encoded);
    Ok(digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}
pub(crate) fn file_identity(m: &Metadata) -> FileIdentity {
    FileIdentity {
        device: m.dev(),
        inode: m.ino(),
    }
}
fn checked_parent(parent: &File) -> Result<FileIdentity, Error> {
    let m = parent.metadata()?;
    if !m.is_dir() || m.ino() == 0 {
        return Err(Error::Rejected("Invalid parent descriptor"));
    }
    Ok(file_identity(&m))
}
pub(crate) fn private_directory(m: &Metadata) -> Result<(), Error> {
    if !m.is_dir()
        || m.uid() != unsafe { libc::geteuid() }
        || m.mode() & 0o7777 != 0o700
        || m.ino() == 0
    {
        return Err(Error::Rejected("Directory must be private and owned"));
    }
    Ok(())
}
pub(crate) fn private_file(m: &Metadata, limit: usize) -> Result<(), Error> {
    if !m.is_file()
        || m.uid() != unsafe { libc::geteuid() }
        || m.mode() & 0o7777 != 0o600
        || m.nlink() != 1
        || m.len() > limit as u64
        || m.ino() == 0
    {
        return Err(Error::Rejected("Invalid retained file metadata"));
    }
    Ok(())
}
fn syscall(result: i32) -> Result<i32, Error> {
    if result < 0 {
        Err(std::io::Error::last_os_error().into())
    } else {
        Ok(result)
    }
}

fn create_operation_directory(directory: &File, name: &CString) -> Result<(), Error> {
    syscall(unsafe { libc::mkdirat(directory.as_raw_fd(), name.as_ptr(), 0o700) })?;
    // A controlled test can model an error reported after the real mutation.
    checkpoint(FaultPoint::MkdirReportedError)
}
fn c_name(name: &str) -> Result<CString, Error> {
    CString::new(name).map_err(|_| Error::Rejected("Invalid private entry name"))
}
pub(crate) fn at(parent: &File, name: &str, flags: i32, mode: u32) -> Result<File, Error> {
    let name = c_name(name)?;
    let fd = syscall(unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            mode,
        )
    })?;
    Ok(unsafe { File::from_raw_fd(fd) })
}
pub(crate) fn create_file(parent: &File, name: &str) -> Result<File, Error> {
    let file = at(
        parent,
        name,
        libc::O_RDWR | libc::O_CREAT | libc::O_EXCL,
        0o600,
    )?;
    file.set_permissions(Permissions::from_mode(0o600))?;
    private_file(&file.metadata()?, 0)?;
    named_matches(parent, name, &file)?;
    Ok(file)
}
pub(crate) fn named_matches(parent: &File, name: &str, file: &File) -> Result<(), Error> {
    let name = c_name(name)?;
    let mut named = std::mem::MaybeUninit::<libc::stat>::uninit();
    syscall(unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            name.as_ptr(),
            named.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    })?;
    // fstatat initialized every field above. No target is followed or opened.
    let named = unsafe { named.assume_init() };
    let opened = file.metadata()?;
    if named.st_dev != opened.dev()
        || named.st_ino != opened.ino()
        || named.st_mode != opened.mode()
        || named.st_uid != opened.uid()
        || named.st_gid != opened.gid()
        || named.st_nlink != opened.nlink()
        || named.st_size < 0
        || named.st_size as u64 != opened.len()
    {
        return Err(Error::Rejected("Private entry was replaced"));
    }
    Ok(())
}
fn read_file(
    parent: &File,
    name: &str,
    limit: usize,
    remaining: &mut usize,
) -> Result<(Vec<u8>, File, Stamp), Error> {
    let mut file = at(parent, name, libc::O_RDONLY, 0)?;
    let before = file.metadata()?;
    private_file(&before, limit)?;
    named_matches(parent, name, &file)?;
    let len: usize = before
        .len()
        .try_into()
        .map_err(|_| Error::Rejected("Retained file too large"))?;
    if len > *remaining {
        return Err(Error::Rejected("Aggregate inspection bound exceeded"));
    }
    *remaining -= len;
    let mut bytes = Vec::with_capacity(len);
    Read::by_ref(&mut file)
        .take(len as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() != len || Stamp::of(&file.metadata()?) != Stamp::of(&before) {
        return Err(Error::Rejected("Private entry changed during read"));
    }
    named_matches(parent, name, &file)?;
    Ok((bytes, file, Stamp::of(&before)))
}
pub(crate) fn names(directory: &File, limit: usize) -> Result<Vec<String>, Error> {
    let opened = at(directory, ".", libc::O_RDONLY | libc::O_DIRECTORY, 0)?;
    let fd = opened.into_raw_fd();
    let pointer = unsafe { libc::fdopendir(fd) };
    if pointer.is_null() {
        let error = std::io::Error::last_os_error();
        drop(unsafe { File::from_raw_fd(fd) });
        return Err(error.into());
    }
    struct Directory(*mut libc::DIR);
    impl Drop for Directory {
        fn drop(&mut self) {
            unsafe {
                libc::closedir(self.0);
            }
        }
    }
    let stream = Directory(pointer);
    let mut result = Vec::new();
    loop {
        unsafe {
            *libc::__errno_location() = 0;
        }
        let entry = unsafe { libc::readdir(stream.0) };
        if entry.is_null() {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(0) {
                return Err(error.into());
            }
            break;
        }
        let value = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
        let value = value
            .to_str()
            .map_err(|_| Error::Rejected("Unknown private entry encoding"))?;
        if value == "." || value == ".." {
            continue;
        }
        if result.len() >= limit {
            return Err(Error::Rejected("Private entry count exceeds bound"));
        }
        result.push(value.to_owned());
    }
    result.sort();
    Ok(result)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FaultPoint {
    MkdirReportedError,
    AfterOperationCreate,
    BeforeBaseWrite,
    AfterBaseWrite,
    AfterBaseSync,
    BeforeLocalWrite,
    AfterLocalWrite,
    AfterLocalSync,
    BeforeIntentWrite,
    AfterIntentWrite,
    AfterIntentSync,
    AfterOperationSync,
    AfterRootSync,
    AfterReadback,
}
#[cfg(test)]
thread_local! {
    static INTERRUPT: std::cell::Cell<Option<FaultPoint>> = const { std::cell::Cell::new(None) };
    static READBACK_MUTATION: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
}
#[cfg(test)]
fn run_readback_mutation() {
    let action = READBACK_MUTATION.with(|slot| slot.borrow_mut().take());
    if let Some(action) = action {
        action();
    }
}
fn checkpoint(point: FaultPoint) -> Result<(), Error> {
    #[cfg(test)]
    if INTERRUPT.with(|slot| slot.get() == Some(point)) {
        if point == FaultPoint::MkdirReportedError {
            return Err(Error::Io(std::io::Error::from_raw_os_error(libc::EIO)));
        }
        return Err(Error::Incomplete);
    }
    #[cfg(not(test))]
    let _ = point;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::{self, DirBuilder, OpenOptions},
        os::unix::fs::{DirBuilderExt, OpenOptionsExt},
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
        time::{SystemTime, UNIX_EPOCH},
    };

    static NEXT: AtomicU64 = AtomicU64::new(0);
    const BASE: &str = "\u{feff}base café\r\n中\n";
    const LOCAL: &str = "\u{feff}local café\r\n中\n";

    struct ResetTestHooks;
    impl Drop for ResetTestHooks {
        fn drop(&mut self) {
            INTERRUPT.with(|slot| slot.set(None));
            READBACK_MUTATION.with(|slot| {
                slot.borrow_mut().take();
            });
        }
    }

    #[test]
    fn reported_mkdir_error_after_actual_creation_is_incomplete_and_never_retried() {
        let (root, journal, parent, input) = fixture();
        let mut store = PreparationStore::open(journal).unwrap();
        let reset = ResetTestHooks;
        INTERRUPT.with(|slot| slot.set(Some(FaultPoint::MkdirReportedError)));
        let result = store.prepare(&parent, input.clone());
        drop(reset);
        let operation = root
            .join("journal")
            .join(format!("op-{}", input.operation_id));
        assert!(
            operation.is_dir(),
            "the reported error did not undo the real mutation"
        );
        assert!(
            matches!(result, Err(Error::Incomplete)),
            "post-attempt error must be unconfirmed: {result:?}"
        );
        assert!(matches!(
            store.inspect().unwrap().as_slice(),
            [Inspection::IncompleteOrUnknown { .. }]
        ));
        assert!(store.prepare(&parent, input).is_err());
        assert!(operation.is_dir());
        assert_eq!(
            fs::read(root.join("target/note.mdx")).unwrap(),
            BASE.as_bytes()
        );
    }

    #[test]
    fn changing_a_held_copy_after_read_prevents_prepared_and_verified_acknowledgements() {
        for entry in ["base", "local"] {
            for during_prepare in [true, false] {
                let (root, journal, parent, input) = fixture();
                let mut store = PreparationStore::open(journal).unwrap();
                if !during_prepare {
                    store.prepare(&parent, input.clone()).unwrap();
                }
                let path = root
                    .join("journal")
                    .join(format!("op-{}", input.operation_id))
                    .join(entry);
                let mutation_path = path.clone();
                let _reset = ResetTestHooks;
                READBACK_MUTATION.with(|slot| {
                    *slot.borrow_mut() = Some(Box::new(move || {
                        OpenOptions::new()
                            .append(true)
                            .open(mutation_path)
                            .unwrap()
                            .write_all(b" late")
                            .unwrap();
                    }))
                });
                if during_prepare {
                    assert!(matches!(
                        store.prepare(&parent, input.clone()),
                        Err(Error::Incomplete)
                    ));
                } else {
                    assert!(matches!(
                        store.inspect().unwrap().as_slice(),
                        [Inspection::IncompleteOrUnknown { .. }]
                    ));
                }
                assert!(fs::read(&path).unwrap().ends_with(b" late"));
                assert!(matches!(
                    store.inspect().unwrap().as_slice(),
                    [Inspection::IncompleteOrUnknown { .. }]
                ));
                assert!(store.prepare(&parent, input).is_err());
                assert_eq!(
                    fs::read(root.join("target/note.mdx")).unwrap(),
                    BASE.as_bytes()
                );
            }
        }
    }

    fn fixture() -> (PathBuf, File, File, PreparationInput) {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "pn-preparation-edge-{}-{stamp}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        for name in ["journal", "target"] {
            DirBuilder::new()
                .mode(0o700)
                .create(root.join(name))
                .unwrap();
        }
        let mut original = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(root.join("target/note.mdx"))
            .unwrap();
        original.write_all(BASE.as_bytes()).unwrap();
        let open = |name: &str| {
            OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(root.join(name))
                .unwrap()
        };
        let journal = open("journal");
        let parent = open("target");
        let input = PreparationInput {
            operation_id: "a".repeat(32),
            target_name: "note.mdx".into(),
            expected_parent: file_identity(&parent.metadata().unwrap()),
            expected_original: OriginalIdentity {
                file: file_identity(&original.metadata().unwrap()),
                source: SourceIdentity::of(BASE),
            },
            base: BASE.into(),
            local: LOCAL.into(),
        };
        (root, journal, parent, input)
    }

    /// Logical interruption around actual I/O/sync boundaries, NOT power-loss simulation.
    /// Every synthetic artifact is retained; no Drop cleanup or replay is performed.
    #[test]
    fn every_interruption_edge_retains_unconfirmed_evidence() {
        let points = [
            FaultPoint::AfterOperationCreate,
            FaultPoint::BeforeBaseWrite,
            FaultPoint::AfterBaseWrite,
            FaultPoint::AfterBaseSync,
            FaultPoint::BeforeLocalWrite,
            FaultPoint::AfterLocalWrite,
            FaultPoint::AfterLocalSync,
            FaultPoint::BeforeIntentWrite,
            FaultPoint::AfterIntentWrite,
            FaultPoint::AfterIntentSync,
            FaultPoint::AfterOperationSync,
            FaultPoint::AfterRootSync,
            FaultPoint::AfterReadback,
        ];
        for point in points {
            let (root, journal, parent, input) = fixture();
            let mut store = PreparationStore::open(journal).unwrap();
            INTERRUPT.with(|slot| slot.set(Some(point)));
            let result = store.prepare(&parent, input.clone());
            INTERRUPT.with(|slot| slot.set(None));
            assert!(matches!(result, Err(Error::Incomplete)), "edge {point:?}");
            let operation = root
                .join("journal")
                .join(format!("op-{}", input.operation_id));
            assert!(
                operation.is_dir(),
                "edge {point:?} must retain attempted operation"
            );
            assert_eq!(
                fs::read(root.join("target/note.mdx")).unwrap(),
                BASE.as_bytes()
            );
            drop(store);
            let reopened = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(root.join("journal"))
                .unwrap();
            let mut store = PreparationStore::open(reopened).unwrap();
            let records = store.inspect().unwrap();
            assert_eq!(records.len(), 1);
            let complete_bytes_exist = matches!(
                point,
                FaultPoint::AfterIntentWrite
                    | FaultPoint::AfterIntentSync
                    | FaultPoint::AfterOperationSync
                    | FaultPoint::AfterRootSync
                    | FaultPoint::AfterReadback
            );
            match &records[0] {
                Inspection::CopiesVerifiedUnconfirmed { base, local, .. } => {
                    assert!(complete_bytes_exist);
                    assert_eq!(base.as_bytes(), BASE.as_bytes());
                    assert_eq!(local.as_bytes(), LOCAL.as_bytes());
                }
                Inspection::IncompleteOrUnknown { .. } => assert!(!complete_bytes_exist),
            }
            assert!(
                store.prepare(&parent, input).is_err(),
                "no duplicate retry/repair at {point:?}"
            );
            assert!(operation.is_dir());
        }
    }

    #[test]
    fn dropping_the_store_releases_its_lock_even_when_a_child_inherited_the_descriptor() {
        let (_, directory, _, _) = fixture();
        let reopen = || at(&directory, ".", libc::O_DIRECTORY | libc::O_RDONLY, 0).unwrap();
        let store = PreparationStore::open(reopen()).unwrap();
        // A concurrent subprocess inherits this open file description between
        // fork and exec even though the descriptor has close-on-exec.
        let inherited = store.lock.try_clone().unwrap();
        assert!(PreparationStore::open(reopen()).is_err());
        drop(store);
        assert!(PreparationStore::open(reopen()).is_ok());
        drop(inherited);
    }

    #[test]
    fn oversized_existing_journal_bounds_aggregate_inspection_and_blocks_append() {
        let (root, journal, parent, template) = fixture();
        let mut store = PreparationStore::open(journal).unwrap();
        let source = "x".repeat(crate::MAX_SOURCE_BYTES);
        // Construct valid oversized evidence through private staging, deliberately bypassing
        // prepare's public reservation gate. This models preexisting oversized data, not
        // an authorized production bypass, and every resulting artifact is retained.
        for n in 0..9 {
            let mut input = template.clone();
            input.operation_id = format!("{n:032x}");
            input.base = source.clone();
            input.local = source.clone();
            input.expected_original.source = SourceIdentity::of(&source);
            let name = format!("op-{}", input.operation_id);
            let encoded_name = c_name(&name).unwrap();
            syscall(unsafe {
                libc::mkdirat(store.directory.as_raw_fd(), encoded_name.as_ptr(), 0o700)
            })
            .unwrap();
            let staged = store.stage(&parent, input.expected_parent, &name, input);
            assert_eq!(staged.is_ok(), n < 8);
        }
        let records = store.inspect().unwrap();
        assert_eq!(records.len(), 9);
        let bytes: usize = records
            .iter()
            .map(|record| match record {
                Inspection::CopiesVerifiedUnconfirmed { base, local, .. } => {
                    base.len() + local.len()
                }
                Inspection::IncompleteOrUnknown { .. } => 0,
            })
            .sum();
        assert!(bytes <= MAX_APP_BYTES);
        assert!(records
            .iter()
            .any(|record| matches!(record, Inspection::IncompleteOrUnknown { .. })));
        let mut next = template;
        next.operation_id = format!("{:032x}", 10);
        assert!(store.prepare(&parent, next).is_err());
        assert!(!root
            .join("journal")
            .join(format!("op-{:032x}", 10))
            .exists());
    }
}
