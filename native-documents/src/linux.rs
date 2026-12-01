//! Descriptor-relative Linux operations. The final pathname is never followed.
use crate::{Error, MAX_SOURCE_BYTES};
use sha2::{Digest, Sha256};
use std::{
    ffi::{CStr, CString, OsStr},
    fs::{File, Metadata, OpenOptions},
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt},
        },
    },
    path::{Path, PathBuf},
};
#[derive(Clone)]
pub(crate) struct Snapshot {
    pub metadata: Metadata,
    pub digest: [u8; 32],
}
impl Snapshot {
    pub(crate) fn matches(&self, other: &Self) -> bool {
        self.metadata.dev() == other.metadata.dev()
            && self.metadata.ino() == other.metadata.ino()
            && self.digest == other.digest
    }

    fn validate_observed_metadata(&self, current: &Metadata) -> Result<(), Error> {
        check_observed_owner(&self.metadata, unsafe { libc::geteuid() })?;
        check_observed_owner(current, unsafe { libc::geteuid() })?;
        if self.metadata.dev() != current.dev()
            || self.metadata.ino() != current.ino()
            || self.metadata.mode() != current.mode()
            || self.metadata.mtime() != current.mtime()
            || self.metadata.mtime_nsec() != current.mtime_nsec()
            || self.metadata.ctime() != current.ctime()
            || self.metadata.ctime_nsec() != current.ctime_nsec()
        {
            return Err(Error::Conflict);
        }
        Ok(())
    }

    pub(super) fn validate_observed_match(&self, current: &Self) -> Result<(), Error> {
        self.validate_observed_metadata(&current.metadata)?;
        if self.digest != current.digest {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}
pub(crate) struct AuthorizedFile {
    directory: File,
    name: CString,
    pub path: PathBuf,
    pub snapshot: Option<Snapshot>,
}
fn c_name(name: &OsStr) -> Result<CString, Error> {
    CString::new(name.as_bytes()).map_err(|_| Error::Rejected("Invalid file name"))
}
fn io_result(result: libc::c_int) -> Result<libc::c_int, Error> {
    if result < 0 {
        Err(std::io::Error::last_os_error().into())
    } else {
        Ok(result)
    }
}
fn at(
    directory: &File,
    name: &CString,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> Result<File, Error> {
    // SAFETY: directory owns a live descriptor; name is NUL-terminated. A successful
    // openat returns a new owned descriptor, transferred exactly once to File.
    let fd = io_result(unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            mode,
        )
    })?;
    Ok(unsafe { File::from_raw_fd(fd) })
}
fn read(file: &mut File) -> Result<(Snapshot, String), Error> {
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(Error::Rejected("Only regular source files are supported"));
    }
    if metadata.len() > MAX_SOURCE_BYTES as u64 {
        return Err(Error::Rejected("File exceeds 500 KB limit"));
    }
    let mut bytes = Vec::new();
    file.take((MAX_SOURCE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_SOURCE_BYTES {
        return Err(Error::Rejected("File exceeds 500 KB limit"));
    }
    let after = file.metadata()?;
    if metadata.len() != after.len()
        || metadata.mtime() != after.mtime()
        || metadata.mtime_nsec() != after.mtime_nsec()
        || metadata.ctime() != after.ctime()
        || metadata.ctime_nsec() != after.ctime_nsec()
    {
        return Err(Error::Conflict);
    }
    let digest = Sha256::digest(&bytes).into();
    let source = String::from_utf8(bytes)
        .map_err(|_| Error::Rejected("File is not valid UTF-8; source was not modified"))?;
    Ok((
        Snapshot {
            metadata: after,
            digest,
        },
        source,
    ))
}
fn read_pinned(pinned: &File) -> Result<(Snapshot, String), Error> {
    if !pinned.metadata()?.is_file() {
        return Err(Error::Rejected("Only regular source files are supported"));
    }
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
    read(&mut file)
}
impl AuthorizedFile {
    pub(super) fn parent_descriptor(&self) -> &File {
        &self.directory
    }

    pub(super) fn endpoint(&self) -> Result<(u64, u64, &CStr), Error> {
        let parent = self.directory.metadata()?;
        Ok((parent.dev(), parent.ino(), &self.name))
    }

    /// Final metadata check against a name freshly resolved from its vault capability.
    pub(super) fn validate_observed_name(&self, expected: &Snapshot) -> Result<(), Error> {
        self.pin_observed_name(expected).map(drop)
    }
    pub(super) fn pin_observed_name(&self, expected: &Snapshot) -> Result<File, Error> {
        let pinned = at(&self.directory, &self.name, libc::O_PATH, 0)?;
        expected.validate_observed_metadata(&pinned.metadata()?)?;
        Ok(pinned)
    }

    pub(super) fn entry_exists(&self) -> Result<bool, Error> {
        // O_PATH | O_NOFOLLOW observes even a dangling symlink without opening its target.
        match at(&self.directory, &self.name, libc::O_PATH, 0) {
            Ok(_) => Ok(true),
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// A validated parent capability and absent-target intent; never reads the destination.
    /// Existing/racing entries are rejected by write's RENAME_NOREPLACE publication.
    pub(crate) fn missing_anchored(
        directory: File,
        name: &OsStr,
        path: PathBuf,
    ) -> Result<Self, Error> {
        Ok(Self {
            directory,
            name: c_name(name)?,
            path,
            snapshot: None,
        })
    }

    pub fn select(path: &Path, allow_missing: bool) -> Result<(Self, String), Error> {
        if !path.is_absolute() {
            return Err(Error::Rejected(
                "Native picker must select an absolute path",
            ));
        }
        let extension = path.extension().and_then(OsStr::to_str).unwrap_or("");
        if !crate::supported_source_extension(extension) {
            return Err(Error::Rejected(
                "Select a supported Markdown or source module file",
            ));
        }
        let name = path
            .file_name()
            .ok_or(Error::Rejected("Missing file name"))?;
        let parent = path
            .parent()
            .ok_or(Error::Rejected("Missing parent directory"))?
            .canonicalize()?;
        let directory = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&parent)?;
        name.to_str()
            .ok_or(Error::Rejected("Selected file name must be UTF-8"))?;
        let name_c = c_name(name)?;
        let existing = at(&directory, &name_c, libc::O_RDONLY | libc::O_NONBLOCK, 0);
        let (snapshot, source) = match existing {
            Ok(mut file) => {
                let (s, t) = read(&mut file)?;
                (Some(s), t)
            }
            Err(Error::Io(e)) if allow_missing && e.kind() == std::io::ErrorKind::NotFound => {
                (None, String::new())
            }
            Err(e) => return Err(e),
        };
        Ok((
            Self {
                directory,
                name: name_c,
                path: parent.join(name),
                snapshot,
            },
            source,
        ))
    }
    /// The directory and O_PATH file are already anchored by the authorized walker.
    /// Reopen the pinned *regular* inode through procfs, never an attacker-swappable name.
    pub(crate) fn select_anchored(
        directory: File,
        name: &OsStr,
        path: PathBuf,
        pinned: File,
    ) -> Result<(Self, String), Error> {
        let (snapshot, source) = read_pinned(&pinned)?;
        Ok((
            Self {
                directory,
                name: c_name(name)?,
                path,
                snapshot: Some(snapshot),
            },
            source,
        ))
    }
    pub(crate) fn reread(&self) -> Result<(Snapshot, String), Error> {
        let mut file = at(
            &self.directory,
            &self.name,
            libc::O_RDONLY | libc::O_NONBLOCK,
            0,
        )?;
        read(&mut file)
    }
    fn require_current_parent(&self) -> Result<(), Error> {
        use std::path::Component;
        let parent = self
            .path
            .parent()
            .ok_or(Error::Rejected("Detached source path"))?;
        let mut current = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open("/")?;
        for component in parent.components() {
            match component {
                Component::RootDir => {}
                Component::Normal(name) => {
                    current = at(
                        &current,
                        &c_name(name)?,
                        libc::O_RDONLY | libc::O_DIRECTORY,
                        0,
                    )?
                }
                _ => return Err(Error::Rejected("Detached source path")),
            }
        }
        let expected = self.directory.metadata()?;
        let actual = current.metadata()?;
        if expected.dev() != actual.dev() || expected.ino() != actual.ino() {
            return Err(Error::Rejected("Authorized source directory was detached"));
        }
        Ok(())
    }
    fn validate_observed_snapshot(&self, snapshot: &Snapshot) -> Result<(), Error> {
        check_observed_owner(&snapshot.metadata, unsafe { libc::geteuid() })?;
        // Reopen relative to the same capability to reject final-name replacement
        // during the first read. Both complete reads are bounded and strict UTF-8.
        let pinned = at(&self.directory, &self.name, libc::O_PATH, 0)?;
        let (current, _) = read_pinned(&pinned)?;
        snapshot.validate_observed_match(&current)?;
        self.require_current_parent()
    }
    pub(crate) fn observe(&self) -> Result<(Snapshot, String), Error> {
        self.require_current_parent()?;
        let (snapshot, source) = self.reread()?;
        self.validate_observed_snapshot(&snapshot)?;
        Ok((snapshot, source))
    }
    pub(crate) fn write_observed(
        &mut self,
        source: &str,
        expected: &Snapshot,
    ) -> Result<bool, Error> {
        self.require_current_parent()?;
        let permits = crate::relocation::permit_file(self)?;
        permits.check(
            self.parent_descriptor(),
            self.endpoint()?,
            Some(&expected.metadata),
        )?;
        let previous = self.snapshot.replace(expected.clone());
        let result = self.write_permitted(source);
        if result.is_err() {
            self.snapshot = previous;
        }
        result
    }
    pub(crate) fn watch(&self) -> Result<crate::SourceWatch, Error> {
        self.observe()?;
        let watch = crate::SourceWatch::new(&self.directory, &self.name)?;
        // The watch is installed before this second check; registration races
        // cannot publish an unchecked path, and initial reconciliation is required.
        self.observe()?;
        Ok(watch)
    }
    pub(super) fn pin_regular(&self) -> Result<(File, Snapshot), Error> {
        let pinned = at(&self.directory, &self.name, libc::O_PATH, 0)?;
        let (snapshot, _) = read_pinned(&pinned)?;
        Ok((pinned, snapshot))
    }
    fn current(&self) -> Result<(File, Snapshot), Error> {
        let mut file = at(
            &self.directory,
            &self.name,
            libc::O_RDONLY | libc::O_NONBLOCK,
            0,
        )?;
        let (s, _) = read(&mut file)?;
        Ok((file, s))
    }
    pub fn write(&mut self, source: &str) -> Result<bool, Error> {
        let _permit = crate::relocation::permit_file(self)?;
        self.write_permitted(source)
    }

    fn write_permitted(&mut self, source: &str) -> Result<bool, Error> {
        self.write_permitted_with(source, |_| Ok(()))
    }

    pub(super) fn write_permitted_with(
        &mut self,
        source: &str,
        before_publication: impl FnOnce(&File) -> Result<(), Error>,
    ) -> Result<bool, Error> {
        let before = if let Some(expected) = &self.snapshot {
            let (file, now) = self.current().map_err(|_| Error::Conflict)?;
            if !expected.matches(&now) {
                return Err(Error::Conflict);
            }
            if now.metadata.uid() != unsafe { libc::geteuid() } {
                return Err(Error::Rejected("Save requires file ownership; use Save As"));
            }
            if now.metadata.mode() & 0o200 == 0 {
                return Err(Error::Rejected(
                    "File is read-only; use Save As or restore write permission",
                ));
            }
            Some((file, now))
        } else {
            None
        };
        let mut temporary = Temporary::create(&self.directory)?;
        temporary.file.write_all(source.as_bytes())?;
        if let Some((original, old)) = &before {
            // Preserve group and xattrs (including ACLs) before commit. Unsupported
            // metadata is an error, never silently stripped from the user's file.
            io_result(unsafe { libc::fchown(temporary.file.as_raw_fd(), !0, old.metadata.gid()) })?;
            copy_xattrs(original, &temporary.file)?;
            io_result(unsafe {
                libc::fchmod(temporary.file.as_raw_fd(), old.metadata.mode() & 0o777)
            })?;
        }
        temporary.file.sync_all()?;
        let committed_metadata = temporary.file.metadata()?;
        if let Some((_, old)) = &before {
            let (_, last) = self.current().map_err(|_| Error::Conflict)?;
            if !old.matches(&last)
                || old.metadata.ctime() != last.metadata.ctime()
                || old.metadata.ctime_nsec() != last.metadata.ctime_nsec()
            {
                return Err(Error::Conflict);
            }
        }
        // SAFETY: both names and directory descriptors remain live for the syscall.
        // RENAME_NOREPLACE is essential for a picker-selected absent destination.
        let flags = if self.snapshot.is_none() {
            libc::RENAME_NOREPLACE
        } else {
            0
        };
        before_publication(&temporary.file)?;
        let renamed = unsafe {
            libc::renameat2(
                self.directory.as_raw_fd(),
                temporary.name.as_ptr(),
                self.directory.as_raw_fd(),
                self.name.as_ptr(),
                flags,
            )
        };
        if renamed < 0 {
            let e = std::io::Error::last_os_error();
            if flags == libc::RENAME_NOREPLACE && e.kind() == std::io::ErrorKind::AlreadyExists {
                return Err(Error::Conflict);
            }
            // Once publication was attempted, a failed syscall (notably I/O
            // failure) cannot establish that the target remained unchanged.
            return Err(Error::PublicationUncertain(e));
        }
        temporary.committed = true;
        self.snapshot = Some(Snapshot {
            metadata: committed_metadata,
            digest: Sha256::digest(source.as_bytes()).into(),
        });
        // A failed directory sync cannot undo a committed rename. Return the new
        // revision with a durability warning rather than pretending no write happened.
        Ok(self.directory.sync_all().is_ok())
    }
}
struct Temporary<'a> {
    directory: &'a File,
    name: CString,
    file: File,
    committed: bool,
}
impl<'a> Temporary<'a> {
    fn create(directory: &'a File) -> Result<Self, Error> {
        let name = CString::new(format!(".pn-save-{}", crate::random_id()?)).unwrap();
        let file = at(
            directory,
            &name,
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
            0o600,
        )?;
        Ok(Self {
            directory,
            name,
            file,
            committed: false,
        })
    }
}
impl Drop for Temporary<'_> {
    fn drop(&mut self) {
        if !self.committed {
            unsafe { libc::unlinkat(self.directory.as_raw_fd(), self.name.as_ptr(), 0) };
        }
    }
}
fn copy_xattrs(source: &File, target: &File) -> Result<(), Error> {
    // Linux bounds each value; additionally bound aggregate metadata allocation.
    let length = unsafe { libc::flistxattr(source.as_raw_fd(), std::ptr::null_mut(), 0) };
    if length < 0 {
        let e = std::io::Error::last_os_error();
        if e.raw_os_error() == Some(libc::ENOTSUP) {
            return Ok(());
        }
        return Err(e.into());
    }
    if length as usize > 65536 {
        return Err(Error::Rejected("File has excessive extended metadata"));
    }
    let mut names = vec![0u8; length as usize];
    let got =
        unsafe { libc::flistxattr(source.as_raw_fd(), names.as_mut_ptr().cast(), names.len()) };
    if got < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    if got as usize > names.len() {
        return Err(Error::Conflict);
    }
    names.truncate(got as usize);
    let mut total = 0;
    for name in names.split(|b| *b == 0).filter(|n| !n.is_empty()) {
        let name = CString::new(name).unwrap();
        let size =
            unsafe { libc::fgetxattr(source.as_raw_fd(), name.as_ptr(), std::ptr::null_mut(), 0) };
        if size < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        total += size as usize;
        if total > 1024 * 1024 {
            return Err(Error::Rejected("File has excessive extended metadata"));
        }
        let mut value = vec![0u8; size as usize];
        let got = unsafe {
            libc::fgetxattr(
                source.as_raw_fd(),
                name.as_ptr(),
                value.as_mut_ptr().cast(),
                value.len(),
            )
        };
        if got < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if got as usize > value.len() {
            return Err(Error::Conflict);
        }
        io_result(unsafe {
            libc::fsetxattr(
                target.as_raw_fd(),
                name.as_ptr(),
                value.as_ptr().cast(),
                got as usize,
                0,
            )
        })?;
    }
    Ok(())
}

pub(super) fn check_observed_owner(
    metadata: &Metadata,
    expected_uid: libc::uid_t,
) -> Result<(), Error> {
    if metadata.uid() != expected_uid || metadata.nlink() != 1 || metadata.mode() & 0o400 == 0 {
        return Err(Error::Rejected(
            "Observation requires a readable, singly-linked owned source",
        ));
    }
    Ok(())
}
#[cfg(test)]
mod observation_owner_tests {
    use super::*;
    #[test]
    fn replacement_after_source_read_is_rejected_before_observation_publication() {
        let root =
            std::env::temp_dir().join(format!("pn-observe-race-{}", crate::random_id().unwrap()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("note.mdx");
        std::fs::write(&path, "captured").unwrap();
        let (file, _) = AuthorizedFile::select(&path, false).unwrap();
        let (captured, _) = file.reread().unwrap();
        let incoming = root.join("incoming.mdx");
        std::fs::write(&incoming, "new revision").unwrap();
        std::fs::rename(&incoming, &path).unwrap();
        assert!(file.validate_observed_snapshot(&captured).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new revision");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn ancestor_replacement_after_read_is_detached_even_with_unchanged_open_inode() {
        let root = std::env::temp_dir().join(format!(
            "pn-observe-ancestor-{}",
            crate::random_id().unwrap()
        ));
        let selected = root.join("selected");
        std::fs::create_dir_all(&selected).unwrap();
        let path = selected.join("note.mdx");
        std::fs::write(&path, "captured").unwrap();
        let (file, _) = AuthorizedFile::select(&path, false).unwrap();
        let (captured, _) = file.reread().unwrap();
        std::fs::rename(&selected, root.join("moved")).unwrap();
        std::fs::create_dir(&selected).unwrap();
        std::fs::write(&path, "unselected").unwrap();
        assert!(file.validate_observed_snapshot(&captured).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "unselected");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn wrong_owner_is_rejected_without_requiring_privileged_chown() {
        let path =
            std::env::temp_dir().join(format!("pn-observe-owner-{}", crate::random_id().unwrap()));
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .unwrap();
        let metadata = file.metadata().unwrap();
        assert!(check_observed_owner(&metadata, metadata.uid()).is_ok());
        assert!(check_observed_owner(&metadata, metadata.uid().wrapping_add(1)).is_err());
        std::fs::remove_file(path).unwrap();
    }
}
