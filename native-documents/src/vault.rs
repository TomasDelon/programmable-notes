//! One explicit OS folder selection, bounded before any grant is published.
//! Skip only real directories named .git, node_modules, or .programmable-notes.
//! Other regular non-source files are ignored; symlinks and special entries fail closed.
use crate::{
    linux::AuthorizedFile, CreatedDirectory, Error, InventoryEntry, InventoryEntryKind,
    MAX_DOCUMENTS, MAX_SOURCE_BYTES, MAX_TOTAL_BYTES,
};
use std::{
    collections::HashSet,
    ffi::{CStr, CString, OsStr, OsString},
    fs::{File, OpenOptions, ReadDir},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{
            ffi::{OsStrExt, OsStringExt},
            fs::{MetadataExt, OpenOptionsExt},
        },
    },
    path::{Path, PathBuf},
};
mod attachments;
pub use attachments::{prepare_attachments, PreparedAttachment, VaultAttachment};
mod folder_import;
pub use folder_import::{ImportedFolder, PreparedFolderImport};

const MAX_DEPTH: usize = 16;
const MAX_ENTRIES: usize = 4096;
const MAX_RELATIVE_BYTES: usize = 4096;
const EXCLUDED_DIRECTORIES: [&str; 3] = [".git", "node_modules", ".programmable-notes"];

fn valid_relative_components(path: &str, max_components: usize) -> bool {
    !path.is_empty()
        && path.len() <= MAX_RELATIVE_BYTES
        && !path.contains(['\0', '\\'])
        && !Path::new(path).is_absolute()
        && !path.split('/').any(|part| {
            part.is_empty() || part == "." || part == ".." || EXCLUDED_DIRECTORIES.contains(&part)
        })
        && path.split('/').count() <= max_components
}

pub(crate) fn validate_folder_path(path: &str) -> Result<(), Error> {
    if !valid_relative_components(path, MAX_DEPTH) {
        return Err(Error::Rejected("Unsupported vault directory path"));
    }
    Ok(())
}

pub(crate) fn validate_source_path(path: &str) -> Result<(), Error> {
    if !valid_relative_components(path, MAX_DEPTH + 1)
        || !Path::new(path)
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(crate::supported_source_extension)
    {
        return Err(Error::Rejected("Unsupported vault source path"));
    }
    Ok(())
}

pub(crate) fn validate_source_paths(paths: &[String]) -> Result<(), Error> {
    let mut unique = HashSet::new();
    for path in paths {
        validate_source_path(path)?;
        if !unique.insert(path) {
            return Err(Error::Rejected("Duplicate vault source path"));
        }
    }
    Ok(())
}
pub(super) fn open_at(parent: &File, name: &OsStr, flags: libc::c_int) -> Result<File, Error> {
    let name =
        CString::new(name.as_bytes()).map_err(|_| Error::Rejected("Invalid folder entry name"))?;
    // SAFETY: live parent descriptor and NUL-terminated name; successful fd becomes one File.
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}
struct Directory(*mut libc::DIR);
impl Drop for Directory {
    fn drop(&mut self) {
        unsafe {
            libc::closedir(self.0);
        }
    }
}
fn names(directory: &File, entries: &mut usize) -> Result<Vec<OsString>, Error> {
    // Open a distinct stream; dup would share the directory seek offset.
    let stream_fd = open_at(
        directory,
        OsStr::new("."),
        libc::O_RDONLY | libc::O_DIRECTORY,
    )?;
    use std::os::fd::IntoRawFd;
    let fd = stream_fd.into_raw_fd();
    let stream = unsafe { libc::fdopendir(fd) };
    if stream.is_null() {
        let error = std::io::Error::last_os_error();
        unsafe {
            libc::close(fd);
        }
        return Err(error.into());
    }
    let stream = Directory(stream);
    let mut names = Vec::new();
    loop {
        // SAFETY: a live DIR owns its descriptor; readdir data is copied before next call.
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
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
        if name == b"." || name == b".." {
            continue;
        }
        *entries += 1;
        if *entries > MAX_ENTRIES {
            return Err(Error::Rejected("Folder exceeds 4096 entry limit"));
        }
        names.push(OsString::from_vec(name.to_vec()));
    }
    names.sort();
    Ok(names)
}
struct Walk {
    entries: usize,
    source_only: bool,
}
struct SourceEntry<'a> {
    directory: &'a File,
    name: &'a OsStr,
    logical_path: &'a str,
    pinned: File,
    bytes: u64,
}
impl Walk {
    fn visit(
        &mut self,
        directory: &File,
        relative: &Path,
        depth: usize,
        source: &mut impl FnMut(SourceEntry<'_>) -> Result<(), Error>,
    ) -> Result<(), Error> {
        for name in names(directory, &mut self.entries)? {
            let relative = relative.join(&name);
            if relative.as_os_str().as_bytes().len() > MAX_RELATIVE_BYTES {
                return Err(Error::Rejected(
                    "Folder relative path exceeds 4096 byte limit",
                ));
            }
            // O_PATH opens no device and does not follow symlinks. Classification and reads
            // refer to this pinned inode even if its directory entry changes concurrently.
            let pinned = open_at(directory, &name, libc::O_PATH)?;
            let metadata = pinned.metadata()?;
            if metadata.is_dir() {
                if EXCLUDED_DIRECTORIES
                    .iter()
                    .any(|skip| name == OsStr::new(skip))
                {
                    if self.source_only {
                        return Err(Error::Rejected("Folder contains a reserved directory"));
                    }
                    continue;
                }
                if depth >= MAX_DEPTH {
                    return Err(Error::Rejected("Folder exceeds 16 directory depth limit"));
                }
                // Reopen our pinned directory for iteration, not the mutable entry name.
                let child = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
                    .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
                self.visit(&child, &relative, depth + 1, source)?;
            } else if metadata.is_file() {
                if !relative
                    .extension()
                    .and_then(OsStr::to_str)
                    .is_some_and(crate::supported_source_extension)
                {
                    if self.source_only {
                        return Err(Error::Rejected(
                            "Folder contains a file other than Markdown, MDX, JavaScript or TypeScript",
                        ));
                    }
                    continue;
                }
                let logical_path = relative
                    .to_str()
                    .ok_or(Error::Rejected("Folder source paths must be UTF-8"))?;
                source(SourceEntry {
                    directory,
                    name: &name,
                    logical_path,
                    pinned,
                    bytes: metadata.len(),
                })?;
            } else {
                return Err(Error::Rejected(
                    "Folder contains a symbolic link or special file",
                ));
            }
        }
        Ok(())
    }
}
/// Fixed work and reply-row bounds for one metadata page.
pub const INVENTORY_PAGE_WORK: usize = 256;
// E <=4096 entries, D <=E+1 directories. Walking charges check+next for each
// entry/EOF and classify for each entry, plus one root-frame initialization:
// 3E+2D+1 <=5E+3. Final verification charges
// root clone + at most16 component opens + stamp check per directory:18D.
// No per-page ancestor rescan is hidden in these counts. At most94229 work units
// need369 pages; one completion margin gives370.
pub const MAX_INVENTORY_PAGES: usize = 370;

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct DirectoryStamp {
    dev: u64,
    ino: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}
impl DirectoryStamp {
    pub(crate) fn read(directory: &File) -> Result<Self, Error> {
        let metadata = directory.metadata()?;
        if !metadata.is_dir() {
            return Err(Error::Conflict);
        }
        Ok(Self {
            dev: metadata.dev(),
            ino: metadata.ino(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        })
    }
    pub(crate) fn check(&self, directory: &File) -> Result<(), Error> {
        if *self != Self::read(directory)? {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}
struct InventoryFrame {
    directory: File,
    stream: ReadDir,
    relative: PathBuf,
    depth: usize,
    stamp: DirectoryStamp,
    check_next: bool,
}
impl InventoryFrame {
    fn new(directory: File, relative: PathBuf, depth: usize) -> Result<Self, Error> {
        let stamp = DirectoryStamp::read(&directory)?;
        // read_dir opens an independent stream on this still-owned descriptor.
        // dup/try_clone must not be used as the iterator: their seek offsets share.
        let stream = std::fs::read_dir(format!("/proc/self/fd/{}", directory.as_raw_fd()))?;
        stamp.check(&directory)?;
        Ok(Self {
            directory,
            stream,
            relative,
            depth,
            stamp,
            check_next: true,
        })
    }
}
struct VerifiedDirectory {
    relative: PathBuf,
    stamp: DirectoryStamp,
}
struct DirectoryVerification {
    directory: File,
    components: std::vec::IntoIter<OsString>,
}
/// An observational metadata walk. It never opens a source payload or file grant.
/// A completed sweep is not an atomic snapshot against arbitrary concurrent writers.
pub struct InventorySweep {
    root: File,
    initialized: bool,
    stack: Vec<InventoryFrame>,
    pending: Option<OsString>,
    directories: Vec<VerifiedDirectory>,
    verification: Option<DirectoryVerification>,
    verified: usize,
    visited: usize,
    pages: usize,
    finished: bool,
    failed: bool,
}
pub struct InventoryPage {
    pub entries: Vec<InventoryEntry>,
    pub complete: bool,
    /// Charged native steps; includes frame checks, EOF and final path verification.
    pub work: usize,
    pub visited: usize,
}
impl InventorySweep {
    fn new(directory: &File) -> Result<Self, Error> {
        let root = directory.try_clone()?;
        Ok(Self {
            root,
            initialized: false,
            stack: Vec::new(),
            pending: None,
            directories: Vec::new(),
            verification: None,
            verified: 0,
            visited: 0,
            pages: 0,
            finished: false,
            failed: false,
        })
    }
    pub fn advance(&mut self) -> Result<InventoryPage, Error> {
        if self.finished || self.failed || self.pages >= MAX_INVENTORY_PAGES {
            return Err(Error::Rejected("Inventory sweep is no longer active"));
        }
        let result = self.advance_page();
        if result.is_err() {
            self.failed = true;
        }
        result
    }
    fn advance_page(&mut self) -> Result<InventoryPage, Error> {
        let mut entries = Vec::new();
        let mut work = 0;
        while work < INVENTORY_PAGE_WORK {
            if !self.initialized {
                work += 1;
                let frame = InventoryFrame::new(self.root.try_clone()?, PathBuf::new(), 0)?;
                self.directories.push(VerifiedDirectory {
                    relative: PathBuf::new(),
                    stamp: frame.stamp.clone(),
                });
                self.stack.push(frame);
                self.initialized = true;
            } else if let Some(name) = self.pending.take() {
                work += 1;
                let frame = self
                    .stack
                    .last()
                    .expect("Pending entry retains its parent frame");
                let relative = frame.relative.join(&name);
                if relative.as_os_str().as_bytes().len() > MAX_RELATIVE_BYTES {
                    return Err(Error::Rejected(
                        "Folder relative path exceeds 4096 byte limit",
                    ));
                }
                let pinned = open_at(&frame.directory, &name, libc::O_PATH)?;
                let metadata = pinned.metadata()?;
                if metadata.is_dir() {
                    if EXCLUDED_DIRECTORIES
                        .iter()
                        .any(|skip| name == OsStr::new(skip))
                    {
                        continue;
                    }
                    if frame.depth >= MAX_DEPTH {
                        return Err(Error::Rejected("Folder exceeds 16 directory depth limit"));
                    }
                    let child = OpenOptions::new()
                        .read(true)
                        .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
                        .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
                    let logical_path = relative
                        .to_str()
                        .ok_or(Error::Rejected("Folder directory paths must be UTF-8"))?;
                    if !valid_relative_components(logical_path, MAX_DEPTH) {
                        return Err(Error::Rejected("Unsupported vault directory path"));
                    }
                    // Directory metadata is emitted in this already-charged classification
                    // step. No additional walk, deferred empty-directory test or restart
                    // work is introduced; the existing 4096/256/370 bounds still apply.
                    entries.push(InventoryEntry {
                        logical_path: logical_path.to_owned(),
                        kind: InventoryEntryKind::Directory,
                    });
                    let child = InventoryFrame::new(child, relative, frame.depth + 1)?;
                    self.directories.push(VerifiedDirectory {
                        relative: child.relative.clone(),
                        stamp: child.stamp.clone(),
                    });
                    self.stack.push(child);
                } else if metadata.is_file() {
                    if !relative
                        .extension()
                        .and_then(OsStr::to_str)
                        .is_some_and(crate::supported_source_extension)
                    {
                        continue;
                    }
                    let logical_path = relative
                        .to_str()
                        .ok_or(Error::Rejected("Folder source paths must be UTF-8"))?;
                    validate_source_path(logical_path)?;
                    entries.push(InventoryEntry {
                        logical_path: logical_path.to_owned(),
                        kind: InventoryEntryKind::File {
                            bytes: metadata.len(),
                        },
                    });
                } else {
                    return Err(Error::Rejected(
                        "Folder contains a symbolic link or special file",
                    ));
                }
            } else if let Some(frame) = self.stack.last_mut() {
                work += 1;
                if frame.check_next {
                    frame.stamp.check(&frame.directory)?;
                    frame.check_next = false;
                } else {
                    frame.check_next = true;
                    match frame.stream.next() {
                        Some(entry) => {
                            let name = entry?.file_name();
                            self.visited += 1;
                            if self.visited > MAX_ENTRIES {
                                return Err(Error::Rejected("Folder exceeds 4096 entry limit"));
                            }
                            self.pending = Some(name);
                        }
                        None => {
                            self.stack.pop();
                        }
                    }
                }
            } else if self.verified < self.directories.len() {
                work += 1;
                if let Some(verification) = self.verification.as_mut() {
                    if let Some(name) = verification.components.next() {
                        // Rewalk from the retained root, never from its mutable display label.
                        verification.directory = open_at(
                            &verification.directory,
                            &name,
                            libc::O_RDONLY | libc::O_DIRECTORY,
                        )
                        .map_err(|_| Error::Conflict)?;
                    } else {
                        self.directories[self.verified]
                            .stamp
                            .check(&verification.directory)?;
                        self.verification = None;
                        self.verified += 1;
                    }
                } else {
                    let components = self.directories[self.verified]
                        .relative
                        .components()
                        .map(|part| part.as_os_str().to_owned())
                        .collect::<Vec<_>>()
                        .into_iter();
                    self.verification = Some(DirectoryVerification {
                        directory: self.root.try_clone()?,
                        components,
                    });
                }
            } else {
                break;
            }
        }
        self.pages += 1;
        self.finished = self.stack.is_empty()
            && self.pending.is_none()
            && self.verified == self.directories.len();
        Ok(InventoryPage {
            entries,
            complete: self.finished,
            work,
            visited: self.visited,
        })
    }
}

fn select_root(root: &Path) -> Result<File, Error> {
    if !root.is_absolute()
        || root
            .as_os_str()
            .as_bytes()
            .split(|b| *b == b'/')
            .any(|part| part == b"." || part == b"..")
    {
        return Err(Error::Rejected(
            "Select an absolute folder without traversal components",
        ));
    }
    let mut directory = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open("/")?;
    for component in root.components() {
        if let std::path::Component::Normal(name) = component {
            directory = open_at(&directory, name, libc::O_RDONLY | libc::O_DIRECTORY)?;
        }
    }
    Ok(directory)
}

/// Trusted-host directory capability, never constructed from document runtime input.
pub struct Vault {
    directory: File,
    // Separate OS selections of the same directory have distinct origins.
    pub(super) origin: std::sync::Arc<()>,
    // Original selection spelling is a label only; it may become stale after a rename.
    display_root: PathBuf,
    pub(super) copy_refused_through: std::sync::atomic::AtomicU64,
    pub(super) move_inspection:
        std::sync::Mutex<Option<crate::relocation_intent::RecoveryDelivery>>,
    pub(super) copy_receipt: std::sync::Mutex<Option<super::copy_journal::Delivered>>,
    pub(super) copy_attempt: std::sync::Mutex<Option<super::vault_copy::Attempt>>,
}
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportStatus {
    Imported,
    Occupied,
    Refused,
    Uncertain,
    Unattempted,
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSource {
    pub relative_path: String,
    pub status: ImportStatus,
}

pub struct PreparedImport(Vec<(String, String)>);

impl PreparedImport {
    /// Called only with paths returned by the trusted editor's OS file picker.
    pub fn from_selection(sources: &[PathBuf]) -> Result<Self, Error> {
        if sources.is_empty() || sources.len() > MAX_DOCUMENTS {
            return Err(Error::Rejected("Select between one and 32 source files"));
        }
        let mut names = HashSet::with_capacity(sources.len());
        let mut prepared = Vec::with_capacity(sources.len());
        let mut total = 0;
        for path in sources {
            let name = path
                .file_name()
                .and_then(OsStr::to_str)
                .ok_or(Error::Rejected("Each source filename must be UTF-8"))?;
            validate_source_path(name)?;
            if !names.insert(name) {
                return Err(Error::Rejected(
                    "The selection contains duplicate filenames",
                ));
            }
            let parent = path
                .parent()
                .filter(|parent| parent.is_absolute())
                .ok_or(Error::Rejected("Choose local source files"))?;
            let selection = Vault::select_authorized(parent)?;
            let (_, source) = selection.select_source(name)?;
            total += source.len();
            if total > MAX_TOTAL_BYTES {
                return Err(Error::Rejected("The selection exceeds 8 MiB"));
            }
            prepared.push((name.to_owned(), source));
        }
        Ok(Self(prepared))
    }
}

fn publish_import_with(
    prepared: PreparedImport,
    mut write: impl FnMut(&str, &str) -> Result<bool, Error>,
) -> Vec<ImportedSource> {
    let mut stopped = false;
    prepared
        .0
        .into_iter()
        .map(|(name, source)| {
            let status = if stopped {
                ImportStatus::Unattempted
            } else {
                match write(&name, &source) {
                    Ok(true) => ImportStatus::Imported,
                    Err(Error::Conflict) => ImportStatus::Occupied,
                    Ok(false) | Err(Error::PublicationUncertain(_)) => {
                        stopped = true;
                        ImportStatus::Uncertain
                    }
                    Err(_) => ImportStatus::Refused,
                }
            };
            ImportedSource {
                relative_path: name,
                status,
            }
        })
        .collect()
}

impl Vault {
    /// Copy the prepared batch into this authorized vault without replacing occupants.
    pub fn publish_import(&self, prepared: PreparedImport) -> Vec<ImportedSource> {
        publish_import_with(prepared, |name, source| {
            let mut target = self.prepare_create(name)?;
            if target.entry_exists()? {
                return Err(Error::Conflict);
            }
            target.write(source)
        })
    }

    /// Call only after OS folder authorization; never expose this path-taking API as IPC.
    pub fn select_authorized(root: &Path) -> Result<Self, Error> {
        Ok(Self::from_directory(select_root(root)?, root.to_path_buf()))
    }

    fn from_directory(directory: File, display_root: PathBuf) -> Self {
        Self {
            directory,
            origin: Default::default(),
            display_root,
            copy_refused_through: Default::default(),
            copy_receipt: Default::default(),
            move_inspection: Default::default(),
            copy_attempt: Default::default(),
        }
    }

    /// Publish an exact new note in this freshly authorized destination folder.
    /// The caller receives a durability result, never an editing grant.
    pub fn export_note(&self, name: &str, source: &str) -> Result<bool, Error> {
        if !valid_relative_components(name, 1)
            || !Path::new(name)
                .extension()
                .and_then(OsStr::to_str)
                .is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("mdx")
                })
        {
            return Err(Error::Rejected(
                "Export requires a Markdown or MDX filename",
            ));
        }
        if self.display_root.components().any(|component| {
            component
                .as_os_str()
                .to_str()
                .is_some_and(|name| EXCLUDED_DIRECTORIES.contains(&name))
        }) {
            return Err(Error::Rejected(
                "Choose a folder outside private vault storage",
            ));
        }
        if source.len() > MAX_SOURCE_BYTES {
            return Err(Error::Rejected("File exceeds 500 KB limit"));
        }
        let mut target = self.prepare_create(name)?;
        if target.entry_exists()? {
            return Err(Error::Conflict);
        }
        target.write(source)
    }

    /// Metadata is observational, not an atomic snapshot or authority to open/write a path.
    /// Only the root descriptor is retained; source payloads and file grants are not opened.
    pub fn begin_inventory(&self) -> Result<InventorySweep, Error> {
        InventorySweep::new(&self.directory)
    }
    pub fn inventory(&self) -> Result<Vec<InventoryEntry>, Error> {
        let mut sweep = self.begin_inventory()?;
        let mut entries = Vec::new();
        loop {
            let page = sweep.advance()?;
            entries.extend(page.entries);
            if page.complete {
                break;
            }
        }
        entries.sort_by(|a, b| a.logical_path.cmp(&b.logical_path));
        Ok(entries)
    }

    /// Create one directory in a captured parent; never create parents or replace entries.
    /// The logical path is a label, not a child grant or a live ancestry guarantee.
    /// On uncertain publication, reconcile rather than automatically retrying.
    pub fn create_directory(&self, path: &str) -> Result<CreatedDirectory, Error> {
        let mut created = CreatedDirectory {
            logical_path: path.to_owned(),
            durability_warning: false,
        };
        let (directory, name) = self.resolve_folder_parent(path)?;
        let name = CString::new(name.as_bytes())
            .map_err(|_| Error::Rejected("Invalid folder entry name"))?;
        let metadata = directory.metadata()?;
        let _permit = crate::relocation::permit_endpoint(
            &directory,
            (metadata.dev(), metadata.ino(), &name),
            None,
        )?;
        // SAFETY: live captured directory descriptor and validated NUL-terminated
        // basename. mkdirat atomically refuses every existing destination kind.
        let result = unsafe { libc::mkdirat(directory.as_raw_fd(), name.as_ptr(), 0o700) };
        let result = if result == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        };
        #[cfg(test)]
        let result = tests::directory_mkdir_result(result);
        if let Err(error) = result {
            return Err(if error.kind() == std::io::ErrorKind::AlreadyExists {
                Error::Conflict
            } else {
                Error::PublicationUncertain(error)
            });
        }
        // Creation was acknowledged. A sync failure must not erase that fact or
        // trigger rollback against a possibly replaced pathname.
        let synced = directory.sync_all();
        #[cfg(test)]
        let synced = tests::directory_sync_result(synced);
        created.durability_warning = synced.is_err();
        Ok(created)
    }

    pub(super) fn root_descriptor(&self) -> &File {
        &self.directory
    }

    pub(crate) fn display_root(&self) -> &Path {
        &self.display_root
    }

    pub(crate) fn select_source(&self, path: &str) -> Result<(AuthorizedFile, String), Error> {
        let (directory, name) = self.resolve_parent(path)?;
        let pinned = open_at(&directory, name, libc::O_PATH)?;
        let metadata = pinned.metadata()?;
        if !metadata.is_file() {
            return Err(Error::Rejected("Vault source must be a regular file"));
        }
        if metadata.len() > MAX_SOURCE_BYTES as u64 {
            return Err(Error::Rejected("File exceeds 500 KB limit"));
        }
        AuthorizedFile::select_anchored(directory, name, self.display_root.join(path), pinned)
    }

    pub(crate) fn prepare_create(&self, path: &str) -> Result<AuthorizedFile, Error> {
        let (directory, name) = self.resolve_parent(path)?;
        AuthorizedFile::missing_anchored(directory, name, self.display_root.join(path))
    }

    pub(crate) fn resolve_folder_parent<'a>(
        &self,
        path: &'a str,
    ) -> Result<(File, &'a str), Error> {
        validate_folder_path(path)?;
        let (parent, name) = self.resolve_validated_parent(path)?;
        Ok((
            parent,
            name.to_str()
                .ok_or(Error::Rejected("Invalid folder name"))?,
        ))
    }

    pub(super) fn resolve_parent<'a>(&self, path: &'a str) -> Result<(File, &'a OsStr), Error> {
        validate_source_path(path)?;
        self.resolve_validated_parent(path)
    }

    // Both callers validate before any I/O; source extension/depth policy stays
    // in resolve_parent, while directory creation uses its own stricter depth.
    fn resolve_validated_parent<'a>(&self, path: &'a str) -> Result<(File, &'a OsStr), Error> {
        let mut directory = self.directory.try_clone()?;
        let mut components = path.split('/');
        let name = components.next_back().unwrap(); // Nonempty, validated relative path.
        for parent in components {
            let pinned = open_at(&directory, OsStr::new(parent), libc::O_PATH)?;
            let metadata = pinned.metadata()?;
            if !metadata.is_dir() {
                return Err(Error::Rejected(
                    "Vault source parent must be a real directory",
                ));
            }
            directory = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
                .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
        }
        Ok((directory, OsStr::new(name)))
    }

    fn visit(
        &self,
        source: &mut impl FnMut(SourceEntry<'_>) -> Result<(), Error>,
    ) -> Result<(), Error> {
        Walk {
            entries: 0,
            source_only: false,
        }
        .visit(&self.directory, Path::new(""), 0, source)
    }
}

pub(crate) fn collect(root: &Path) -> Result<Vec<(AuthorizedFile, String)>, Error> {
    let vault = Vault::select_authorized(root)?;
    let mut files = Vec::new();
    let mut bytes = 0;
    vault.visit(&mut |entry| {
        if files.len() >= MAX_DOCUMENTS {
            return Err(Error::Rejected("Folder exceeds 32 source file limit"));
        }
        if entry.bytes > MAX_SOURCE_BYTES as u64 {
            return Err(Error::Rejected("File exceeds 500 KB limit"));
        }
        let (file, source) = AuthorizedFile::select_anchored(
            entry.directory.try_clone()?,
            entry.name,
            root.join(entry.logical_path),
            entry.pinned,
        )?;
        bytes += source.len();
        if bytes > MAX_TOTAL_BYTES {
            return Err(Error::Rejected("Folder exceeds 8 MiB source limit"));
        }
        files.push((file, source));
        Ok(())
    })?;
    Ok(files)
}

#[cfg(test)]
mod tests {
    #[test]
    fn uncertain_import_retains_prior_success_and_never_dispatches_the_tail() {
        let prepared = super::PreparedImport(
            ["confirmed.md", "unknown.md", "later.mdx"]
                .into_iter()
                .map(|name| (name.into(), format!("source for {name}")))
                .collect(),
        );
        let mut attempted = Vec::new();
        let outcomes = super::publish_import_with(prepared, |name, source| {
            assert_eq!(source, format!("source for {name}"));
            attempted.push(name.to_owned());
            match name {
                "confirmed.md" => Ok(true),
                "unknown.md" => Err(crate::Error::PublicationUncertain(std::io::Error::other(
                    "sync reply lost",
                ))),
                _ => panic!("a new write was attempted after uncertain publication"),
            }
        });
        assert_eq!(attempted, ["confirmed.md", "unknown.md"]);
        assert_eq!(
            outcomes
                .into_iter()
                .map(|file| file.status)
                .collect::<Vec<_>>(),
            [
                super::ImportStatus::Imported,
                super::ImportStatus::Uncertain,
                super::ImportStatus::Unattempted,
            ]
        );
    }

    use super::Vault;
    use crate::{random_id, Error};
    use std::{fs, path::PathBuf};

    #[derive(Clone, Copy, PartialEq)]
    enum DirectoryFault {
        None,
        MkdirReply,
        SyncReply,
    }
    thread_local! {
        static DIRECTORY_FAULT: std::cell::Cell<DirectoryFault> = const {
            std::cell::Cell::new(DirectoryFault::None)
        };
    }
    pub(super) fn directory_mkdir_result(result: std::io::Result<()>) -> std::io::Result<()> {
        if result.is_ok() && DIRECTORY_FAULT.with(|fault| fault.get() == DirectoryFault::MkdirReply)
        {
            Err(std::io::Error::from_raw_os_error(libc::EIO))
        } else {
            result
        }
    }
    pub(super) fn directory_sync_result(result: std::io::Result<()>) -> std::io::Result<()> {
        if DIRECTORY_FAULT.with(|fault| fault.get() == DirectoryFault::SyncReply) {
            Err(std::io::Error::from_raw_os_error(libc::EIO))
        } else {
            result
        }
    }
    struct Fault;
    impl Fault {
        fn inject(value: DirectoryFault) -> Self {
            DIRECTORY_FAULT.with(|fault| {
                assert!(fault.get() == DirectoryFault::None);
                fault.set(value);
            });
            Self
        }
    }
    impl Drop for Fault {
        fn drop(&mut self) {
            DIRECTORY_FAULT.with(|fault| fault.set(DirectoryFault::None));
        }
    }

    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn injected_mkdir_error_after_real_publication_reports_uncertainty_without_rollback() {
        let fixture = Fixture(
            PathBuf::from("/tmp").join(format!("pn-directory-uncertain-{}", random_id().unwrap())),
        );
        fs::create_dir(&fixture.0).unwrap();
        let vault = Vault::select_authorized(&fixture.0).unwrap();
        let _fault = Fault::inject(DirectoryFault::MkdirReply);
        assert!(
            matches!(vault.create_directory("published"), Err(Error::PublicationUncertain(error)) if error.raw_os_error() == Some(libc::EIO))
        );
        assert!(fixture.0.join("published").is_dir());
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 1);
    }

    #[test]
    fn injected_parent_sync_failure_returns_acknowledged_creation_with_warning() {
        let fixture = Fixture(
            PathBuf::from("/tmp").join(format!("pn-directory-sync-{}", random_id().unwrap())),
        );
        fs::create_dir(&fixture.0).unwrap();
        let vault = Vault::select_authorized(&fixture.0).unwrap();
        let _fault = Fault::inject(DirectoryFault::SyncReply);
        let created = vault.create_directory("published").unwrap();
        assert_eq!(created.logical_path, "published");
        assert!(created.durability_warning);
        assert!(fixture.0.join("published").is_dir());
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 1);
    }

    #[test]
    fn prepared_missing_target_cannot_replace_an_intervening_creator() {
        let fixture = Fixture(
            PathBuf::from("/tmp")
                .join(format!("pn-vault-create-prepared-{}", random_id().unwrap())),
        );
        fs::create_dir(&fixture.0).unwrap();
        let vault = Vault::select_authorized(&fixture.0).unwrap();
        // This is the same private production preparation used by Store::create_vault.
        let mut prepared = vault.prepare_create("note.mdx").unwrap();
        let winner = fixture.0.join("note.mdx");
        fs::write(&winner, "intervening creator\r\n😀").unwrap();
        assert!(matches!(
            prepared.write("must not replace"),
            Err(Error::Conflict)
        ));
        assert_eq!(
            fs::read(winner).unwrap(),
            "intervening creator\r\n😀".as_bytes()
        );
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 1);
    }
}
