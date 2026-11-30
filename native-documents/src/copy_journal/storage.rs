use super::{JournalError, MAX_RECORD};
use crate::preparation::{at, file_identity, named_matches, private_file, FileIdentity};
use sha2::{Digest, Sha256};
use std::{
    ffi::CString,
    fs::{File, OpenOptions},
    io::{Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
};

pub(super) fn hash(domain: &[u8], bytes: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(domain);
    hash.update(bytes);
    hash.finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
pub(super) fn read(
    directory: &File,
    name: &str,
    limit: usize,
) -> Result<(File, Vec<u8>), JournalError> {
    let pinned = at(directory, name, libc::O_PATH, 0)?;
    let before = pinned.metadata()?;
    private_file(&before, limit)?;
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
    let mut bytes = Vec::with_capacity(before.len() as usize);
    Read::by_ref(&mut file)
        .take(before.len() + 1)
        .read_to_end(&mut bytes)?;
    let after = file.metadata()?;
    private_file(&after, limit)?;
    named_matches(directory, name, &file)?;
    if before.len() != bytes.len() as u64
        || before.len() != after.len()
        || before.ctime() != after.ctime()
        || before.ctime_nsec() != after.ctime_nsec()
    {
        return Err(JournalError::Invalid);
    }
    Ok((file, bytes))
}

pub(super) fn persist(
    directory: &File,
    name: &str,
    encode: impl FnOnce(FileIdentity) -> Result<Vec<u8>, JournalError>,
) -> Result<(), JournalError> {
    let part = format!("{name}.part");
    // A crash during the write drops an unnamed inode. Only a complete,
    // synced record can occupy a visible staging slot.
    let mut file = at(directory, ".", libc::O_TMPFILE | libc::O_RDWR, 0o600)?;
    initialize_outcome(&file)?;
    let bytes = encode(file_identity(&file.metadata()?))?;
    if bytes.len() > MAX_RECORD {
        return Err(JournalError::Invalid);
    }
    file.write_all(&bytes)?;
    file.sync_all()?;
    let old_fd = CString::new(format!("/proc/self/fd/{}", file.as_raw_fd()))
        .map_err(|_| JournalError::Invalid)?;
    let staged = CString::new(part.as_str()).map_err(|_| JournalError::Invalid)?;
    // Use the descriptor link so unprivileged applications need no
    // CAP_DAC_READ_SEARCH. linkat refuses an occupied staging name.
    if unsafe {
        libc::linkat(
            libc::AT_FDCWD,
            old_fd.as_ptr(),
            directory.as_raw_fd(),
            staged.as_ptr(),
            libc::AT_SYMLINK_FOLLOW,
        )
    } < 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    directory.sync_all()?;
    #[cfg(test)]
    super::tests::interrupt("staged")?;
    if read(directory, &part, bytes.len())?.1 != bytes {
        return Err(JournalError::Invalid);
    }
    named_matches(directory, &part, &file)?;
    let old = CString::new(part).map_err(|_| JournalError::Invalid)?;
    let new = CString::new(name).map_err(|_| JournalError::Invalid)?;
    // SAFETY: only fixed, validated journal entry names and a live private directory.
    if unsafe {
        libc::renameat2(
            directory.as_raw_fd(),
            old.as_ptr(),
            directory.as_raw_fd(),
            new.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } < 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    directory.sync_all()?;
    named_matches(directory, name, &file)?;
    if read(directory, name, bytes.len())?.1 != bytes {
        return Err(JournalError::Invalid);
    }
    Ok(())
}
pub(super) fn retire(directory: &File, name: &str, held: &File) -> Result<(), JournalError> {
    named_matches(directory, name, held)?;
    let name = CString::new(name).map_err(|_| JournalError::Invalid)?;
    // Caller supplies only the exact per-attempt, acknowledged private journal entry.
    if unsafe { libc::unlinkat(directory.as_raw_fd(), name.as_ptr(), 0) } < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    directory.sync_all()?;
    Ok(())
}

// Bind definitive refusal to the same inode as the immutable intent. Unlinking
// the single acknowledged entry retires both atomically across process death.
const ARMED: &[u8] = b"armed-v1";
const REFUSED: &std::ffi::CStr = c"user.pn_copy_refused";
pub(super) fn is_refused(file: &File, expected: &[u8]) -> Result<bool, JournalError> {
    let mut data = [0u8; 64];
    let n = unsafe {
        libc::fgetxattr(
            file.as_raw_fd(),
            REFUSED.as_ptr(),
            data.as_mut_ptr().cast(),
            data.len(),
        )
    };
    if n < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    if &data[..n as usize] == ARMED {
        return Ok(false);
    }
    if &data[..n as usize] != expected {
        return Err(JournalError::Invalid);
    }
    Ok(true)
}
fn initialize_outcome(file: &File) -> Result<(), JournalError> {
    // Missing metadata is ambiguous after a crash. Prove xattrs work before
    // linking even the preparatory record, and require the marker on every read.
    let rc = unsafe {
        libc::fsetxattr(
            file.as_raw_fd(),
            REFUSED.as_ptr(),
            ARMED.as_ptr().cast(),
            ARMED.len(),
            libc::XATTR_CREATE,
        )
    };
    if rc < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
pub(super) fn mark_refused(file: &File, expected: &[u8]) -> Result<(), JournalError> {
    let rc = unsafe {
        libc::fsetxattr(
            file.as_raw_fd(),
            REFUSED.as_ptr(),
            expected.as_ptr().cast(),
            expected.len(),
            libc::XATTR_REPLACE,
        )
    };
    if rc < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    file.sync_all()?;
    if !is_refused(file, expected)? {
        return Err(JournalError::Invalid);
    }
    Ok(())
}
