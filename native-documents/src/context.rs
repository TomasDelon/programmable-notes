//! Fixed private preferences and identity-bound continuity of a selected vault.
//! Cooperating writers serialize under a nonblocking lock. Valid context uses ordinary
//! atomic last-writer replacement, NOT filesystem CAS. Noncooperating same-UID valid
//! substitution after the final check is outside this auxiliary-store guarantee.
use serde::{Deserialize, Serialize};
use std::{
    ffi::{CString, OsStr},
    fs::{File, Metadata, OpenOptions},
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt},
        },
    },
    path::{Component, Path},
};

pub const MAX_CONTEXT_BYTES: usize = 16 * 1024;
pub const CONTEXT_FILE: &str = "context-v1.json";
const READ_WARNING: &str =
    "Saved workspace preferences could not be read safely. Existing state was retained.";
const WRITE_WARNING: &str =
    "Workspace preferences could not be saved safely. Existing state was retained.";
const UNCERTAIN_WARNING: &str = "Workspace preference save completion could not be confirmed.";
fn required_nullable<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Source,
    Preview,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Light,
    Dark,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DisplayPlugins {
    pub math: bool,
    pub react: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DisplayPreferences {
    pub mode: Mode,
    pub theme: Theme,
    pub show_component_source: bool,
    pub core_plugins: DisplayPlugins,
}
impl Default for DisplayPreferences {
    fn default() -> Self {
        Self {
            mode: Mode::Source,
            theme: Theme::Dark,
            show_component_source: false,
            core_plugins: DisplayPlugins {
                math: true,
                react: true,
            },
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VaultHint {
    pub display_path: String,
    #[serde(deserialize_with = "required_nullable")]
    pub relative_path: Option<String>,
}
impl VaultHint {
    pub fn valid(&self) -> bool {
        !self.display_path.is_empty()
            && self.display_path.len() <= 4096
            && !self.display_path.contains('\0')
            && Path::new(&self.display_path).is_absolute()
            && self
                .relative_path
                .as_ref()
                .is_none_or(|path| crate::vault::validate_source_path(path).is_ok())
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContextState {
    pub schema: u8,
    pub display: DisplayPreferences,
    #[serde(deserialize_with = "required_nullable")]
    pub last_vault_hint: Option<VaultHint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vault_authority: Option<VaultAuthority>,
}
impl Default for ContextState {
    fn default() -> Self {
        Self {
            schema: 1,
            display: DisplayPreferences::default(),
            last_vault_hint: None,
            vault_authority: None,
        }
    }
}
impl ContextState {
    fn valid(&self) -> bool {
        self.schema == 1
            && self.last_vault_hint.as_ref().is_none_or(VaultHint::valid)
            && (self.vault_authority.is_none() || self.last_vault_hint.is_some())
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultAuthority(crate::directory_subject::DirectoryId);

pub enum ContextChange {
    Preferences(DisplayPreferences),
    Remember(VaultHint),
    RememberAuthorized(VaultHint, VaultAuthority),
}
impl ContextChange {
    pub fn remember_authorized(hint: VaultHint, vault: &crate::Vault) -> Option<Self> {
        if !hint.valid() || Path::new(&hint.display_path) != vault.display_root() {
            return None;
        }
        let subject = crate::directory_subject::observe_move(vault.root_descriptor()).ok()?;
        Some(Self::RememberAuthorized(hint, VaultAuthority(subject)))
    }
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReadStatus {
    Ready,
    Missing,
    Unavailable,
}
#[derive(Debug, Serialize)]
pub struct ContextRead {
    pub status: ReadStatus,
    pub context: ContextState,
    pub warning: Option<&'static str>,
    pub writable: bool,
}
impl ContextRead {
    pub fn public_read(mut self) -> Self {
        self.context.vault_authority = None;
        self
    }
}
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WriteStatus {
    Saved,
    Refused,
    Unconfirmed,
}
#[derive(Debug, Serialize)]
pub struct ContextWrite {
    pub status: WriteStatus,
    pub warning: Option<&'static str>,
}
impl ContextWrite {
    pub fn refused() -> Self {
        Self {
            status: WriteStatus::Refused,
            warning: Some(WRITE_WARNING),
        }
    }
    fn saved() -> Self {
        Self {
            status: WriteStatus::Saved,
            warning: None,
        }
    }
    fn unconfirmed() -> Self {
        Self {
            status: WriteStatus::Unconfirmed,
            warning: Some(UNCERTAIN_WARNING),
        }
    }
}
fn at(directory: &File, name: &OsStr, flags: i32, mode: u32) -> std::io::Result<File> {
    let name = CString::new(name.as_bytes())
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            mode,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}
fn private(metadata: &Metadata, directory: bool) -> bool {
    private_for(metadata, directory, unsafe { libc::geteuid() })
}
fn private_for(metadata: &Metadata, directory: bool, owner: u32) -> bool {
    metadata.uid() == owner
        && if directory {
            metadata.is_dir() && metadata.mode() & 0o7777 == 0o700
        } else {
            metadata.is_file() && metadata.mode() & 0o7777 == 0o600 && metadata.nlink() == 1
        }
}
pub(crate) fn directory(path: &Path, create: bool) -> Result<Option<File>, ()> {
    if !path.is_absolute()
        || path
            .as_os_str()
            .as_bytes()
            .split(|b| *b == b'/')
            .any(|p| p == b"." || p == b"..")
    {
        return Err(());
    }
    let mut current = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open("/")
        .map_err(|_| ())?;
    for part in path.components() {
        let Component::Normal(name) = part else {
            continue;
        };
        match at(&current, name, libc::O_RDONLY | libc::O_DIRECTORY, 0) {
            Ok(next) => current = next,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && !create => {
                return Ok(None)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let name_c = CString::new(name.as_bytes()).map_err(|_| ())?;
                let result = unsafe { libc::mkdirat(current.as_raw_fd(), name_c.as_ptr(), 0o700) };
                if result < 0
                    && std::io::Error::last_os_error().kind() != std::io::ErrorKind::AlreadyExists
                {
                    return Err(());
                }
                current.sync_all().map_err(|_| ())?;
                current =
                    at(&current, name, libc::O_RDONLY | libc::O_DIRECTORY, 0).map_err(|_| ())?;
            }
            Err(_) => return Err(()),
        }
    }
    if !private(&current.metadata().map_err(|_| ())?, true) {
        return Err(());
    }
    Ok(Some(current))
}
#[derive(PartialEq, Eq)]
struct Identity {
    dev: u64,
    ino: u64,
    uid: u32,
    mode: u32,
    links: u64,
    bytes: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}
impl Identity {
    fn of(metadata: &Metadata) -> Self {
        Self {
            dev: metadata.dev(),
            ino: metadata.ino(),
            uid: metadata.uid(),
            mode: metadata.mode(),
            links: metadata.nlink(),
            bytes: metadata.len(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        }
    }
}
struct Observed {
    state: ContextState,
    baseline: Option<(Identity, Vec<u8>)>,
}
fn observe(directory: &File) -> Result<Observed, ()> {
    let pinned = match at(directory, OsStr::new(CONTEXT_FILE), libc::O_PATH, 0) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Observed {
                state: ContextState::default(),
                baseline: None,
            })
        }
        Err(_) => return Err(()),
    };
    let metadata = pinned.metadata().map_err(|_| ())?;
    if !private(&metadata, false) || metadata.len() > MAX_CONTEXT_BYTES as u64 {
        return Err(());
    }
    // Reopen only this pinned regular inode, never a mutable pathname or device.
    let mut input = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_CLOEXEC)
        .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))
        .map_err(|_| ())?;
    let mut bytes = Vec::new();
    Read::by_ref(&mut input)
        .take((MAX_CONTEXT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| ())?;
    if bytes.len() > MAX_CONTEXT_BYTES
        || Identity::of(&metadata) != Identity::of(&input.metadata().map_err(|_| ())?)
    {
        return Err(());
    }
    let state: ContextState = serde_json::from_slice(&bytes).map_err(|_| ())?;
    if !state.valid() {
        return Err(());
    }
    Ok(Observed {
        state,
        baseline: Some((Identity::of(&metadata), bytes)),
    })
}
/// Fixed internal app_config_dir only. Missing reads never initialize or repair it.
pub fn read(root: &Path) -> ContextRead {
    match directory(root, false)
        .and_then(|directory| directory.map(|directory| observe(&directory)).transpose())
    {
        Ok(Some(observed)) => ContextRead {
            status: if observed.baseline.is_some() {
                ReadStatus::Ready
            } else {
                ReadStatus::Missing
            },
            context: observed.state,
            warning: None,
            writable: true,
        },
        Ok(None) => ContextRead {
            status: ReadStatus::Missing,
            context: ContextState::default(),
            warning: None,
            writable: true,
        },
        Err(()) => ContextRead {
            status: ReadStatus::Unavailable,
            context: ContextState::default(),
            warning: Some(READ_WARNING),
            writable: false,
        },
    }
}

/// Reopen by a no-follow path walk and compare the pinned directory's kernel
/// identity. The persisted identity is a comparison witness, never an open handle.
pub fn restore_vault(root: &Path) -> Option<(crate::Vault, VaultHint)> {
    let state = read(root).context;
    let hint = state.last_vault_hint?;
    let expected = state.vault_authority?;
    let vault = crate::Vault::select_authorized(Path::new(&hint.display_path)).ok()?;
    let current = crate::directory_subject::observe_move(vault.root_descriptor()).ok()?;
    expected.0.same_subject(&current).then_some((vault, hint))
}
fn lock(directory: &File) -> Result<File, ()> {
    let pinned = match at(directory, OsStr::new(".context.lock"), libc::O_PATH, 0) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => at(
            directory,
            OsStr::new(".context.lock"),
            libc::O_RDWR | libc::O_CREAT | libc::O_EXCL,
            0o600,
        )
        .map_err(|_| ())?,
        Err(_) => return Err(()),
    };
    if !private(&pinned.metadata().map_err(|_| ())?, false) {
        return Err(());
    }
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_CLOEXEC)
        .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))
        .map_err(|_| ())?;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } < 0 {
        return Err(());
    }
    Ok(file)
}
struct Pending<'a> {
    directory: &'a File,
    name: CString,
    file: File,
    published: bool,
    retain: bool,
}
impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if !self.published && !self.retain {
            let Ok(named) = at(
                self.directory,
                OsStr::from_bytes(self.name.as_bytes()),
                libc::O_PATH,
                0,
            ) else {
                return;
            };
            let (Ok(named), Ok(owned)) = (named.metadata(), self.file.metadata()) else {
                return;
            };
            if named.dev() == owned.dev() && named.ino() == owned.ino() {
                unsafe {
                    libc::unlinkat(self.directory.as_raw_fd(), self.name.as_ptr(), 0);
                }
            }
        }
    }
}
#[derive(Clone, Copy)]
enum Stage {
    BeforeCheck,
    BeforeRename,
    AfterPublish,
}
fn write_with(
    root: &Path,
    change: ContextChange,
    mut checkpoint: impl FnMut(Stage) -> Result<(), ()>,
) -> ContextWrite {
    if matches!(&change, ContextChange::Remember(hint) | ContextChange::RememberAuthorized(hint, _) if !hint.valid())
    {
        return ContextWrite::refused();
    }
    let directory = match directory(root, false) {
        Ok(Some(directory)) => {
            if observe(&directory).is_err() {
                return ContextWrite::refused();
            }
            directory
        }
        Ok(None) => match directory(root, true) {
            Ok(Some(directory)) => directory,
            _ => return ContextWrite::refused(),
        },
        Err(()) => return ContextWrite::refused(),
    };
    let Ok(_lock) = lock(&directory) else {
        return ContextWrite::refused();
    };
    let Ok(previous) = observe(&directory) else {
        return ContextWrite::refused();
    };
    let mut state = previous.state;
    match change {
        ContextChange::Preferences(display) => state.display = display,
        ContextChange::Remember(hint) => {
            state.last_vault_hint = Some(hint);
            state.vault_authority = None;
        }
        ContextChange::RememberAuthorized(hint, authority) => {
            state.last_vault_hint = Some(hint);
            state.vault_authority = Some(authority);
        }
    }
    let Ok(bytes) = serde_json::to_vec(&state) else {
        return ContextWrite::refused();
    };
    if bytes.len() > MAX_CONTEXT_BYTES {
        return ContextWrite::refused();
    }
    let Ok(id) = crate::random_id() else {
        return ContextWrite::refused();
    };
    let name = CString::new(format!(".pending-context-{id}")).unwrap();
    let Ok(file) = at(
        &directory,
        OsStr::from_bytes(name.as_bytes()),
        libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
        0o600,
    ) else {
        return ContextWrite::refused();
    };
    let mut pending = Pending {
        directory: &directory,
        name,
        file,
        published: false,
        retain: false,
    };
    if pending
        .file
        .write_all(&bytes)
        .and_then(|_| pending.file.sync_all())
        .is_err()
    {
        return ContextWrite::refused();
    }
    let Ok(staged) = pending.file.metadata().map(|m| Identity::of(&m)) else {
        return ContextWrite::refused();
    };
    if checkpoint(Stage::BeforeCheck).is_err() {
        return ContextWrite::refused();
    }
    let Ok(current) = observe(&directory) else {
        return ContextWrite::refused();
    };
    if previous.baseline != current.baseline {
        return ContextWrite::refused();
    }
    // Reopen the fixed root without following any replacement symlink. A pinned
    // retired directory is safe to hold, but cannot confirm a current-context save.
    let Ok(Some(current_root)) = crate::context::directory(root, false) else {
        return ContextWrite::refused();
    };
    let (Ok(current_root), Ok(pinned_root)) = (current_root.metadata(), directory.metadata())
    else {
        return ContextWrite::refused();
    };
    if current_root.dev() != pinned_root.dev() || current_root.ino() != pinned_root.ino() {
        return ContextWrite::refused();
    }
    let Ok(named_pending) = at(
        &directory,
        OsStr::from_bytes(pending.name.as_bytes()),
        libc::O_PATH,
        0,
    )
    .and_then(|f| f.metadata()) else {
        return ContextWrite::refused();
    };
    if Identity::of(&named_pending) != staged {
        return ContextWrite::refused();
    }
    if checkpoint(Stage::BeforeRename).is_err() {
        return ContextWrite::refused();
    }
    let target = CString::new(CONTEXT_FILE).unwrap();
    let flags = if previous.baseline.is_none() {
        libc::RENAME_NOREPLACE
    } else {
        0
    };
    let result = unsafe {
        libc::renameat2(
            directory.as_raw_fd(),
            pending.name.as_ptr(),
            directory.as_raw_fd(),
            target.as_ptr(),
            flags,
        )
    };
    if result < 0 {
        if flags == libc::RENAME_NOREPLACE
            && std::io::Error::last_os_error().kind() == std::io::ErrorKind::AlreadyExists
        {
            return ContextWrite::refused();
        }
        pending.retain = true;
        return ContextWrite::unconfirmed();
    }
    pending.published = true;
    if checkpoint(Stage::AfterPublish).is_err() || directory.sync_all().is_err() {
        return ContextWrite::unconfirmed();
    }
    ContextWrite::saved()
}
/// Fixed private context only; never a source writer or rollback API.
pub fn write(root: &Path, change: ContextChange) -> ContextWrite {
    write_with(root, change, |_| Ok(()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    struct Fixture(std::path::PathBuf);
    impl Fixture {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!(
                "context-race-{}",
                crate::new_vault_session_token().unwrap()
            )))
        }
        fn change() -> ContextChange {
            ContextChange::Preferences(DisplayPreferences::default())
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            if self.0.exists() {
                fs::remove_dir_all(&self.0).unwrap();
            }
        }
    }
    #[test]
    fn private_metadata_requires_the_current_effective_owner() {
        let f = Fixture::new();
        assert_eq!(write(&f.0, Fixture::change()).status, WriteStatus::Saved);
        for (path, is_directory) in [(&f.0, true), (&f.0.join(CONTEXT_FILE), false)] {
            let metadata = fs::metadata(path).unwrap();
            assert!(private_for(&metadata, is_directory, metadata.uid()));
            assert!(!private_for(
                &metadata,
                is_directory,
                metadata.uid().wrapping_add(1)
            ));
        }
    }
    #[test]
    fn refusal_does_not_unlink_a_replaced_pending_name() {
        let f = Fixture::new();
        let mut replacement = None;
        let result = write_with(&f.0, Fixture::change(), |stage| {
            if matches!(stage, Stage::BeforeCheck) {
                let name = fs::read_dir(&f.0)
                    .unwrap()
                    .map(|e| e.unwrap().path())
                    .find(|p| {
                        p.file_name()
                            .unwrap()
                            .to_string_lossy()
                            .starts_with(".pending-context-")
                    })
                    .unwrap();
                fs::rename(&name, f.0.join("held-original")).unwrap();
                fs::write(&name, b"unrelated replacement").unwrap();
                replacement = Some(name);
                return Err(());
            }
            Ok(())
        });
        assert_eq!(result.status, WriteStatus::Refused);
        assert_eq!(
            fs::read(replacement.unwrap()).unwrap(),
            b"unrelated replacement"
        );
    }
    #[test]
    fn observed_root_replacement_refuses_publication_into_retired_directory() {
        let outer = Fixture::new();
        fs::create_dir(&outer.0).unwrap();
        let root = outer.0.join("context");
        assert_eq!(write(&root, Fixture::change()).status, WriteStatus::Saved);
        let result = write_with(&root, Fixture::change(), |stage| {
            if matches!(stage, Stage::BeforeCheck) {
                fs::rename(&root, outer.0.join("retired")).unwrap();
                fs::create_dir(&root).unwrap();
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
            }
            Ok(())
        });
        assert_eq!(result.status, WriteStatus::Refused);
        assert!(!root.join(CONTEXT_FILE).exists());
    }
    #[test]
    fn observed_changed_or_corrupt_state_is_preserved() {
        for replacement in [b"corrupt".as_slice(), br#"{"schema":2}"#.as_slice()] {
            let f = Fixture::new();
            assert_eq!(write(&f.0, Fixture::change()).status, WriteStatus::Saved);
            let result = write_with(&f.0, Fixture::change(), |stage| {
                if matches!(stage, Stage::BeforeCheck) {
                    fs::write(f.0.join(CONTEXT_FILE), replacement).unwrap();
                }
                Ok(())
            });
            assert_eq!(result.status, WriteStatus::Refused);
            assert_eq!(fs::read(f.0.join(CONTEXT_FILE)).unwrap(), replacement);
        }
    }
    #[test]
    fn first_creation_never_replaces_a_racing_target() {
        let f = Fixture::new();
        let result = write_with(&f.0, Fixture::change(), |stage| {
            if matches!(stage, Stage::BeforeRename) {
                fs::write(f.0.join(CONTEXT_FILE), b"racing state").unwrap();
            }
            Ok(())
        });
        assert_eq!(result.status, WriteStatus::Refused);
        assert_eq!(fs::read(f.0.join(CONTEXT_FILE)).unwrap(), b"racing state");
    }
    #[test]
    fn postpublication_failure_is_unconfirmed_without_guessed_rollback() {
        let f = Fixture::new();
        let result = write_with(&f.0, Fixture::change(), |stage| {
            if matches!(stage, Stage::AfterPublish) {
                Err(())
            } else {
                Ok(())
            }
        });
        assert_eq!(result.status, WriteStatus::Unconfirmed);
        assert!(matches!(read(&f.0).status, ReadStatus::Ready));
    }
    #[test]
    fn competing_lock_refuses_promptly_without_replacing_state() {
        let f = Fixture::new();
        assert_eq!(write(&f.0, Fixture::change()).status, WriteStatus::Saved);
        let dir = directory(&f.0, false).unwrap().unwrap();
        let _held = lock(&dir).unwrap();
        let before = fs::read(f.0.join(CONTEXT_FILE)).unwrap();
        assert_eq!(write(&f.0, Fixture::change()).status, WriteStatus::Refused);
        assert_eq!(fs::read(f.0.join(CONTEXT_FILE)).unwrap(), before);
    }
}
