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

pub(crate) fn observe(dir: &File) -> std::io::Result<DirectoryId> {
    #[repr(C)]
    struct Export {
        size: u32,
        kind: i32,
        data: [u8; 128],
    }
    let fd = dir.as_raw_fd();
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
            c".".as_ptr(),
            (&mut h as *mut Export).cast(),
            &mut mount,
            0,
        )
    };
    if ok < 0 || h.size == 0 || h.size > 128 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Stable directory identity is unavailable",
        ));
    }
    let mut uuid = [0u8; 17]; // struct fsuuid2 { u8 len; u8 uuid[16]; }
    let rc = unsafe { libc::ioctl(fd, libc::_IOR::<[u8; 17]>(0x15, 0), uuid.as_mut_ptr()) };
    let volume = if rc == 0
        && (1..=16).contains(&uuid[0])
        && uuid[1..=usize::from(uuid[0])].iter().any(|b| *b != 0)
    {
        Volume::Uuid(uuid[1..=usize::from(uuid[0])].into())
    } else {
        let mut stat = std::mem::MaybeUninit::uninit();
        let rc = unsafe {
            libc::statx(
                fd,
                c".".as_ptr(),
                0,
                libc::STATX_MNT_ID_UNIQUE,
                stat.as_mut_ptr(),
            )
        };
        if rc < 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "Stable directory identity is unavailable",
            ));
        }
        let stat = unsafe { stat.assume_init() };
        if stat.stx_mask & libc::STATX_MNT_ID_UNIQUE == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "Stable directory identity is unavailable",
            ));
        }
        let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?;
        let boot = boot.trim();
        if boot.len() != 36 || !boot.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "Stable directory identity is unavailable",
            ));
        }
        Volume::Mounted {
            boot: boot.into(),
            mount: stat.stx_mnt_id,
        }
    };
    Ok(DirectoryId {
        file: file_identity(&dir.metadata()?),
        kind: h.kind,
        handle: h.data[..h.size as usize].into(),
        volume,
    })
}
