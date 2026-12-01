//! One durable, grant-free update intent. The private directory lock serializes
//! publishers and inspectors. Only confirmed attempts release the dispatch fence.
use super::{validate_debian_version, version, MAX_PACKAGE_BYTES};
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsStr,
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, Read, Seek, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    },
    path::{Component, Path, PathBuf},
};

const MANIFEST: &str = "attempt.json";
const PACKAGE: &str = "candidate.deb";
const MAX_RECORD: u64 = 4096;
pub(super) const ERROR: &str = "The previous system update could not be reconciled.";
pub(super) type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub(super) enum Terminal {
    Installed,
    Previous,
}

#[derive(Clone, Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    pub schema: u8,
    pub attempt: String,
    pub uid: u32,
    pub bus_id: String,
    pub daemon_owner: String,
    pub transaction: String,
    pub before: String,
    pub running: String,
    pub expected: String,
    pub digest: String,
    pub terminal: Option<Terminal>,
}

impl Record {
    fn valid(&self) -> bool {
        self.schema == 1
            && uuid::Uuid::parse_str(&self.attempt)
                .is_ok_and(|id| !id.is_nil() && id.to_string() == self.attempt)
            && self.uid == unsafe { libc::geteuid() }
            && self.bus_id.len() == 32
            && self.bus_id.bytes().all(|c| c.is_ascii_hexdigit())
            && self.daemon_owner.len() <= 128
            && zbus::names::UniqueName::try_from(self.daemon_owner.as_str()).is_ok()
            && self.transaction.len() <= 256
            && self
                .transaction
                .strip_prefix('/')
                .and_then(|v| v.split_once('_'))
                .is_some_and(|(number, id)| {
                    !number.is_empty()
                        && number.bytes().all(|v| v.is_ascii_digit())
                        && !id.is_empty()
                        && id.bytes().all(|v| v.is_ascii_alphanumeric())
                })
            && zbus::zvariant::ObjectPath::try_from(self.transaction.as_str()).is_ok()
            && validate_debian_version(&self.before).is_ok()
            && self.before != self.expected
            && version(&self.expected)
                .ok()
                .zip(version(&self.running).ok())
                .is_some_and(|(expected, running)| expected > running)
            && self.digest.len() == 64
            && self.digest.bytes().all(|c| c.is_ascii_hexdigit())
    }
    pub fn matches_installation(&self, terminal: Terminal, installed: &str, running: &str) -> bool {
        match terminal {
            Terminal::Installed => installed == self.expected && running == self.expected,
            Terminal::Previous => installed == self.before && running == self.running,
        }
    }
}
pub(super) fn hash(bytes: &[u8]) -> String {
    digest(&SHA256, bytes)
        .as_ref()
        .iter()
        .map(|v| format!("{v:02x}"))
        .collect()
}
pub(super) struct Store {
    dir: File,
    path: PathBuf,
}
impl Drop for Store {
    fn drop(&mut self) {
        // Fork may duplicate the locked open file description into an unrelated
        // process just before exec. Release explicitly when our work is done.
        let _ = self.dir.unlock();
    }
}
impl Store {
    pub fn open(app_data: &Path, create: bool) -> Result<Option<Self>> {
        if !app_data.is_absolute() {
            return Err(ERROR.into());
        }
        let path = app_data.join("system-update");
        let mut dir = File::open("/").map_err(|_| ERROR)?;
        for component in path.components() {
            let name = match component {
                Component::RootDir => continue,
                Component::Normal(v) => v,
                _ => return Err(ERROR.into()),
            };
            let next = anchored(&dir, name);
            let open = || {
                OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
                    .open(&next)
            };
            match open() {
                Ok(file) => dir = file,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    if !create {
                        return Ok(None);
                    }
                    if let Err(e) = DirBuilder::new().mode(0o700).create(&next) {
                        if e.kind() != io::ErrorKind::AlreadyExists {
                            return Err(ERROR.into());
                        }
                    }
                    dir.sync_all().map_err(|_| ERROR)?;
                    dir = open().map_err(|_| ERROR)?;
                }
                Err(_) => return Err(ERROR.into()),
            }
        }
        let m = dir.metadata().map_err(|_| ERROR)?;
        if !m.is_dir() || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o7777 != 0o700 {
            return Err(ERROR.into());
        }
        dir.try_lock().map_err(|_| ERROR)?;
        Ok(Some(Self { dir, path }))
    }
    pub fn package_path(&self) -> PathBuf {
        self.path.join(PACKAGE)
    }
    fn file(&self, name: &str, write: bool) -> io::Result<File> {
        let path = anchored(&self.dir, OsStr::new(name));
        let pinned = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_PATH | libc::O_NOFOLLOW)
            .open(&path)
        {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound && write => {
                return OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .custom_flags(libc::O_NOFOLLOW)
                    .open(path);
            }
            Err(e) => return Err(e),
        };
        let meta = pinned.metadata()?;
        if !meta.is_file()
            || meta.uid() != unsafe { libc::geteuid() }
            || meta.nlink() != 1
            || meta.mode() & 0o7777 != 0o600
        {
            return Err(io::Error::other(ERROR));
        }
        OpenOptions::new()
            .read(true)
            .write(write)
            .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))
    }
    fn replace(&self, name: &str, bytes: &[u8]) -> Result<()> {
        // Fixed temporary name bounds abandoned storage after interruption.
        let mut temp = self.file("next", true).map_err(|_| ERROR)?;
        temp.set_len(0)
            .and_then(|_| temp.write_all(bytes))
            .and_then(|_| temp.sync_all())
            .map_err(|_| ERROR)?;
        match self.file(name, false) {
            Ok(_) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(_) => return Err(ERROR.into()),
        }
        fs::rename(
            anchored(&self.dir, OsStr::new("next")),
            anchored(&self.dir, OsStr::new(name)),
        )
        .and_then(|_| self.dir.sync_all())
        .map_err(|_| ERROR.into())
    }
    pub fn record(&self) -> Result<Option<Record>> {
        let file = match self.file(MANIFEST, false) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(ERROR.into()),
        };
        let mut bytes = vec![];
        file.take(MAX_RECORD + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| ERROR)?;
        if bytes.len() as u64 > MAX_RECORD {
            return Err(ERROR.into());
        }
        let record: Record = serde_json::from_slice(&bytes).map_err(|_| ERROR)?;
        if !record.valid() {
            return Err(ERROR.into());
        }
        Ok(Some(record))
    }
    pub fn save(&self, record: &Record) -> Result<()> {
        if !record.valid() {
            return Err(ERROR.into());
        }
        let payload = serde_json::to_vec(record).map_err(|_| ERROR)?;
        if payload.len() as u64 > MAX_RECORD {
            return Err(ERROR.into());
        }
        self.replace(MANIFEST, &payload)
    }
    pub fn stage(&self, bytes: &[u8]) -> Result<()> {
        if self.record()?.is_some() || bytes.len() > MAX_PACKAGE_BYTES {
            return Err(ERROR.into());
        }
        self.replace(PACKAGE, bytes)
    }
    fn snapshot_bytes(&self, digest: &str) -> Result<Vec<u8>> {
        let file = self.file(PACKAGE, false).map_err(|_| ERROR)?;
        let mut bytes = vec![];
        file.take(MAX_PACKAGE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| ERROR)?;
        if bytes.len() > MAX_PACKAGE_BYTES || hash(&bytes) != digest {
            return Err(ERROR.into());
        }
        Ok(bytes)
    }
    pub fn verify_stage(&self, record: &Record) -> Result<()> {
        self.snapshot_bytes(&record.digest).map(|_| ())
    }
    pub fn inspect_package(&self, digest: &str, expected: &str) -> Result<()> {
        let bytes = self.snapshot_bytes(digest)?;
        // dpkg-deb sees the captured bytes through inherited stdin. It never
        // reopens the stage name while inspecting metadata.
        let mut snapshot = tempfile::tempfile().map_err(|_| ERROR)?;
        snapshot
            .write_all(&bytes)
            .and_then(|_| snapshot.rewind())
            .map_err(|_| ERROR)?;
        let output = super::tool::Tool::inspect_snapshot(snapshot).map_err(|_| ERROR)?;
        super::check_package_metadata(output, expected)
    }
    pub fn retire(&self, record: &Record) -> Result<()> {
        // Termination + observed version have already been persisted; dropping the
        // intent first is safe. An orphan stage is reused only by a new explicit install.
        self.verify_stage(record)?;
        fs::remove_file(anchored(&self.dir, OsStr::new(MANIFEST)))
            .and_then(|_| self.dir.sync_all())
            .map_err(|_| ERROR)?;
        fs::remove_file(anchored(&self.dir, OsStr::new(PACKAGE)))
            .and_then(|_| self.dir.sync_all())
            .map_err(|_| ERROR.into())
    }
}
fn anchored(dir: &File, name: &OsStr) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd())).join(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn completing_owner_releases_lock_even_with_transient_fork_descriptor() {
        let root = tempfile::tempdir().unwrap();
        let owner = Store::open(root.path(), true).unwrap().unwrap();
        let inherited = owner.dir.try_clone().unwrap();
        assert!(Store::open(root.path(), false).is_err());
        drop(owner);
        let next = Store::open(root.path(), false).unwrap().unwrap();
        drop(inherited);
        assert!(Store::open(root.path(), false).is_err());
        drop(next);
    }
}
