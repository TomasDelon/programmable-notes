//! Compare the kernel's export handle for an already authorized directory. No handle is ever opened.
use crate::preparation::{file_identity, FileIdentity};
use serde::{Deserialize, Serialize};
use std::{fs::File, os::fd::AsRawFd};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct DirectoryId {
    pub(crate) file: FileIdentity,
    volume: Volume,
    kind: i32,
    pub(crate) handle: Vec<u8>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
enum Volume {
    Uuid(Vec<u8>),
    // Filesystems without an on-disk UUID are comparable only in the same
    // boot and same mount. Linux never recycles the unique mount ID in a boot.
    Mounted { boot: String, mount: u64 },
}

impl DirectoryId {
    pub(crate) fn uuid(&self) -> Option<&[u8]> {
        match &self.volume {
            Volume::Uuid(uuid) => Some(uuid),
            _ => None,
        }
    }
    pub(crate) fn export_kind(&self) -> i32 {
        self.kind
    }
    pub(crate) fn same_subject(&self, other: &Self) -> bool {
        self == other
            || (self.uuid().is_some()
                && self.volume == other.volume
                && self.kind == other.kind
                && self.handle == other.handle
                && self.file.inode == other.file.inode)
    }
    pub(crate) fn persistent_volume(&self) -> bool {
        matches!(self.volume, Volume::Uuid(_))
    }
}

/// Native UUID retrieval for kernels without the generic FS_IOC_GETFSUUID.
fn native_uuid(
    filesystem: libc::__fsword_t,
    read_ioctl: impl FnOnce(libc::Ioctl, &mut [u8]) -> bool,
) -> Option<Vec<u8>> {
    let uuid = match filesystem {
        libc::EXT4_SUPER_MAGIC => {
            // linux/ext4.h encodes the size of the two-u32 fsuuid header.
            // Its flexible array must also have room for the returned 16 bytes.
            let mut buffer = [0u8; 24];
            buffer[..4].copy_from_slice(&16u32.to_ne_bytes());
            if !read_ioctl(libc::_IOR::<[u32; 2]>(b'f' as u32, 44), &mut buffer)
                || buffer[..4] != 16u32.to_ne_bytes()
                || buffer[4..8] != [0; 4]
            {
                return None;
            }
            buffer[8..].to_vec()
        }
        libc::BTRFS_SUPER_MAGIC => {
            // linux/btrfs.h places the fsid immediately after two u64s.
            let mut buffer = [0u8; 1024];
            if !read_ioctl(libc::_IOR::<[u64; 128]>(0x94, 31), &mut buffer) {
                return None;
            }
            buffer[16..32].to_vec()
        }
        _ => return None,
    };
    uuid.iter().any(|b| *b != 0).then_some(uuid)
}

pub(crate) fn observe_move(dir: &File) -> std::io::Result<DirectoryId> {
    let mut id = observe(dir)?;
    if !id.persistent_volume() {
        let fd = dir.as_raw_fd();
        let mut stat = std::mem::MaybeUninit::uninit();
        if unsafe { libc::fstatfs(fd, stat.as_mut_ptr()) } == 0 {
            let filesystem = unsafe { stat.assume_init() }.f_type;
            if let Some(uuid) = native_uuid(filesystem, |request, buffer| unsafe {
                libc::ioctl(fd, request, buffer.as_mut_ptr()) == 0
            }) {
                id.volume = Volume::Uuid(uuid);
            }
        }
    }
    Ok(id)
}

fn export(file: &File, regular: bool) -> std::io::Result<(i32, Vec<u8>)> {
    #[repr(C)]
    struct Export {
        size: u32,
        kind: i32,
        data: [u8; 128],
    }
    let fd = file.as_raw_fd();
    let mut h = Export {
        size: 128,
        kind: 0,
        data: [0; 128],
    };
    let mut mount = 0;
    // SAFETY: the C header is followed by exactly the declared writable capacity.
    let ok = unsafe {
        libc::name_to_handle_at(
            fd,
            if regular { c"".as_ptr() } else { c".".as_ptr() },
            (&mut h as *mut Export).cast(),
            &mut mount,
            if regular { libc::AT_EMPTY_PATH } else { 0 },
        )
    };
    if ok < 0 || h.size == 0 || h.size > 128 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Stable directory identity is unavailable",
        ));
    }
    Ok((h.kind, h.data[..h.size as usize].to_vec()))
}

pub(crate) fn regular(file: &File, parent: &DirectoryId) -> std::io::Result<DirectoryId> {
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || file_identity(&metadata).device != parent.file.device
        || !parent.persistent_volume()
    {
        return Err(std::io::Error::other(
            "Persistent regular-file custody is unavailable",
        ));
    }
    let (kind, handle) = export(file, true)?;
    Ok(DirectoryId {
        file: file_identity(&metadata),
        volume: parent.volume.clone(),
        kind,
        handle,
    })
}

pub(crate) fn mount_id(file: &File, mask: u32) -> std::io::Result<u64> {
    let mut stat = std::mem::MaybeUninit::uninit();
    let rc = unsafe {
        libc::statx(
            file.as_raw_fd(),
            c"".as_ptr(),
            libc::AT_EMPTY_PATH,
            mask,
            stat.as_mut_ptr(),
        )
    };
    if rc == 0 {
        let current = unsafe { stat.assume_init() };
        if current.stx_mask & mask != 0 {
            return Ok(current.stx_mnt_id);
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Stable mount identity is unavailable",
    ))
}

pub(crate) fn boot_id() -> std::io::Result<String> {
    let value = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?;
    let boot = value.trim();
    if boot.len() != 36
        || !boot.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        })
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Kernel boot identity is unavailable",
        ));
    }
    Ok(boot.to_owned())
}

pub(crate) fn observe(dir: &File) -> std::io::Result<DirectoryId> {
    let (kind, handle) = export(dir, false)?;
    let fd = dir.as_raw_fd();
    let mut uuid = [0u8; 17]; // struct fsuuid2 { u8 len; u8 uuid[16]; }
    let rc = unsafe { libc::ioctl(fd, libc::_IOR::<[u8; 17]>(0x15, 0), uuid.as_mut_ptr()) };
    let volume = if rc == 0
        && (1..=16).contains(&uuid[0])
        && uuid[1..=usize::from(uuid[0])].iter().any(|b| *b != 0)
    {
        Volume::Uuid(uuid[1..=usize::from(uuid[0])].into())
    } else {
        let mount = mount_id(dir, libc::STATX_MNT_ID_UNIQUE)?;
        Volume::Mounted {
            boot: boot_id()?,
            mount,
        }
    };
    Ok(DirectoryId {
        file: file_identity(&dir.metadata()?),
        kind,
        handle,
        volume,
    })
}

#[cfg(test)]
mod tests {
    use super::native_uuid;

    #[test]
    fn file_move_native_uuid_checks_filesystem_request_and_output() {
        let uuid = [0x81; 16];
        assert_eq!(
            native_uuid(libc::EXT4_SUPER_MAGIC, |request, buffer| {
                assert_eq!(request, libc::_IOR::<[u32; 2]>(0x66, 44));
                assert_eq!(buffer.len(), 24);
                assert_eq!(buffer[..4], 16u32.to_ne_bytes());
                assert!(buffer[4..].iter().all(|b| *b == 0));
                buffer[8..].copy_from_slice(&uuid);
                true
            }),
            Some(uuid.to_vec())
        );
        assert_eq!(
            native_uuid(libc::BTRFS_SUPER_MAGIC, |request, buffer| {
                assert_eq!(request, libc::_IOR::<[u64; 128]>(0x94, 31));
                assert_eq!(buffer.len(), 1024);
                assert!(buffer.iter().all(|b| *b == 0));
                buffer[16..32].copy_from_slice(&uuid);
                true
            }),
            Some(uuid.to_vec())
        );
        assert!(native_uuid(libc::TMPFS_MAGIC, |_, _| panic!(
            "unknown filesystem invoked native ioctl"
        ))
        .is_none());
        for (len, flags, success, payload) in [
            (0u32, 0u32, true, 1),
            (15, 0, true, 1),
            (17, 0, true, 1),
            (16, 1, true, 1),
            (16, 0, false, 1),
            (16, 0, true, 0),
        ] {
            assert!(native_uuid(libc::EXT4_SUPER_MAGIC, |_, buffer| {
                buffer[..4].copy_from_slice(&len.to_ne_bytes());
                buffer[4..8].copy_from_slice(&flags.to_ne_bytes());
                buffer[8..].fill(payload);
                success
            })
            .is_none());
        }
    }
}
