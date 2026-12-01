use super::{open_at, select_root, valid_relative_components, Vault, EXCLUDED_DIRECTORIES};
use crate::{directory_subject::mount_id, preparation, Error};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::{CString, OsStr},
    fs::{File, OpenOptions},
    io::{self, ErrorKind, Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    path::PathBuf,
};

const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_PDF_BYTES: usize = 8 * 1024 * 1024;
const MAX_CATALOG_BYTES: usize = 16 * 1024 * 1024;
const MAX_ASSETS: usize = 256;
const MAX_SELECTION: usize = 16;
const PRIVATE_STORAGE: [&str; 2] = [".programmable-notes", "attachments-v1"];
const UNAVAILABLE: Error = Error::Rejected("Vault attachment storage is unavailable");

#[derive(Debug, PartialEq, Eq)]
pub struct VaultAttachment {
    id: String,
    mime: &'static str,
    bytes: Vec<u8>,
}

impl VaultAttachment {
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn mime(&self) -> &'static str {
        self.mime
    }

    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

/// A regular source selected in the editor's native picker. The renderer
/// supplies no filesystem path or bytes to a later publication request.
pub struct PreparedAttachment {
    name: String,
    attachment: VaultAttachment,
}

impl PreparedAttachment {
    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn attachment(&self) -> &VaultAttachment {
        &self.attachment
    }
}

fn describe(bytes: Vec<u8>) -> Result<VaultAttachment, Error> {
    let (mime, limit) = if bytes.starts_with(b"%PDF-") {
        ("application/pdf", MAX_PDF_BYTES)
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        ("image/png", MAX_IMAGE_BYTES)
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        ("image/jpeg", MAX_IMAGE_BYTES)
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        ("image/webp", MAX_IMAGE_BYTES)
    } else {
        return Err(Error::Rejected(
            "Choose a PNG, JPEG, WebP or PDF attachment",
        ));
    };
    if bytes.len() > limit {
        return Err(Error::Rejected("Attachment exceeds its byte limit"));
    }
    let digest: String = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(VaultAttachment {
        id: format!("sha256:{digest}"),
        mime,
        bytes,
    })
}

fn key(id: &str) -> Result<&str, Error> {
    let digest = id.strip_prefix("sha256:").ok_or(UNAVAILABLE)?;
    check_digest(digest)?;
    Ok(digest)
}

fn check_digest(digest: &str) -> Result<(), Error> {
    if digest.len() != 64
        || !digest
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(UNAVAILABLE);
    }
    Ok(())
}

fn read_bytes(directory: &File, name: &str, pinned: &File) -> Result<(Vec<u8>, File), Error> {
    let before = pinned.metadata()?;
    if !before.is_file() || before.len() == 0 || before.len() > MAX_PDF_BYTES as u64 {
        return Err(Error::Rejected(
            "The attachment must be a regular file up to 8 MiB",
        ));
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
    let mut bytes = Vec::with_capacity(before.len() as usize);
    (&file).take(before.len() + 1).read_to_end(&mut bytes)?;
    let after = file.metadata()?;
    if bytes.len() as u64 != before.len()
        || preparation::file_identity(&before) != preparation::file_identity(&after)
        || (
            before.mtime(),
            before.mtime_nsec(),
            before.ctime(),
            before.ctime_nsec(),
        ) != (
            after.mtime(),
            after.mtime_nsec(),
            after.ctime(),
            after.ctime_nsec(),
        )
        || preparation::named_matches(directory, name, pinned).is_err()
    {
        return Err(Error::Conflict);
    }
    Ok((bytes, file))
}

/// Called only on the native picker result. No publication occurs while the
/// selected files are checked. The editor still verifies decodability.
pub fn prepare_attachments(paths: &[PathBuf]) -> Result<Vec<PreparedAttachment>, Error> {
    if paths.is_empty() || paths.len() > MAX_SELECTION {
        return Err(Error::Rejected("Choose up to 16 attachments"));
    }
    let mut total = 0;
    paths
        .iter()
        .map(|path| {
            let name = path
                .file_name()
                .and_then(OsStr::to_str)
                .ok_or(Error::Rejected("Attachment names must be UTF-8"))?;
            let parent = path.parent().ok_or(UNAVAILABLE)?;
            let directory = select_root(parent)?;
            let pinned = open_at(&directory, OsStr::new(name), libc::O_PATH)?;
            let (bytes, _) = read_bytes(&directory, name, &pinned)?;
            let attachment = describe(bytes)?;
            let declared = match path
                .extension()
                .and_then(OsStr::to_str)
                .map(str::to_ascii_lowercase)
                .as_deref()
            {
                Some("png") => "image/png",
                Some("jpg" | "jpeg") => "image/jpeg",
                Some("webp") => "image/webp",
                Some("pdf") => "application/pdf",
                _ => return Err(Error::Rejected("Unsupported attachment filename")),
            };
            if declared != attachment.mime {
                return Err(Error::Rejected(
                    "The attachment bytes do not match its filename",
                ));
            }
            total += attachment.bytes.len();
            if total > MAX_CATALOG_BYTES {
                return Err(Error::Rejected("Attachments exceed 16 MiB"));
            }
            Ok(PreparedAttachment {
                name: name.into(),
                attachment,
            })
        })
        .collect()
}

fn directory(vault: &Vault, create: bool) -> Result<Option<File>, Error> {
    let mut parent = vault.directory.try_clone()?;
    for name in PRIVATE_STORAGE {
        let flags = libc::O_RDONLY | libc::O_DIRECTORY;
        let child = match open_at(&parent, OsStr::new(name), flags) {
            Ok(child) => child,
            Err(Error::Io(error)) if error.kind() == ErrorKind::NotFound && create => {
                let key = CString::new(name).expect("Fixed attachment folder name");
                if unsafe { libc::mkdirat(parent.as_raw_fd(), key.as_ptr(), 0o700) } < 0 {
                    let failure = io::Error::last_os_error();
                    if failure.kind() != ErrorKind::AlreadyExists {
                        return Err(failure.into());
                    }
                }
                open_at(&parent, OsStr::new(name), flags)?
            }
            Err(Error::Io(error)) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        preparation::private_directory(&child.metadata()?)
            .and_then(|_| preparation::named_matches(&parent, name, &child))
            .map_err(|_| UNAVAILABLE)?;
        if mount_id(&child, libc::STATX_MNT_ID)? != mount_id(&parent, libc::STATX_MNT_ID)? {
            return Err(UNAVAILABLE);
        }
        if create {
            // Repeat on retries in case another writer died before syncing mkdir.
            parent.sync_all()?;
        }
        parent = child;
    }
    Ok(Some(parent))
}

fn read_asset(
    directory: &File,
    id: &str,
    name: &str,
) -> Result<Option<(VaultAttachment, File)>, Error> {
    let pinned = match open_at(directory, OsStr::new(name), libc::O_PATH) {
        Ok(file) => file,
        Err(Error::Io(error)) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    preparation::private_file(&pinned.metadata()?, MAX_PDF_BYTES).map_err(|_| UNAVAILABLE)?;
    if mount_id(&pinned, libc::STATX_MNT_ID)? != mount_id(directory, libc::STATX_MNT_ID)? {
        return Err(UNAVAILABLE);
    }
    let (bytes, file) = read_bytes(directory, name, &pinned)?;
    let asset = describe(bytes)?;
    preparation::private_file(&file.metadata()?, MAX_PDF_BYTES).map_err(|_| UNAVAILABLE)?;
    if asset.id != id {
        return Err(Error::Conflict);
    }
    Ok(Some((asset, file)))
}

fn uncertain() -> Error {
    Error::PublicationUncertain(io::Error::other(
        "Attachment publication could not be verified",
    ))
}

fn publish(directory: &File, name: &str, asset: &VaultAttachment) -> Result<(), Error> {
    if let Some((existing, file)) = read_asset(directory, &asset.id, name)? {
        if existing != *asset {
            return Err(Error::Conflict);
        }
        file.sync_all().map_err(Error::PublicationUncertain)?;
        return verify_publication(directory, name, asset, &file);
    }
    publish_new(directory, name, asset)
}

fn publish_new(directory: &File, name: &str, asset: &VaultAttachment) -> Result<(), Error> {
    let mut staged = preparation::at(directory, ".", libc::O_TMPFILE | libc::O_RDWR, 0o600)
        .map_err(|_| UNAVAILABLE)?;
    staged.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    staged.write_all(&asset.bytes)?;
    staged.sync_all()?;
    let pinned =
        CString::new(format!("/proc/self/fd/{}", staged.as_raw_fd())).map_err(|_| UNAVAILABLE)?;
    let target = CString::new(name).map_err(|_| UNAVAILABLE)?;
    if unsafe {
        libc::linkat(
            libc::AT_FDCWD,
            pinned.as_ptr(),
            directory.as_raw_fd(),
            target.as_ptr(),
            libc::AT_SYMLINK_FOLLOW,
        )
    } < 0
    {
        let failure = io::Error::last_os_error();
        return if failure.kind() == ErrorKind::AlreadyExists {
            Err(Error::Conflict)
        } else {
            Err(Error::PublicationUncertain(failure))
        };
    }
    verify_publication(directory, name, asset, &staged)
}

fn check_catalog(
    directory: &File,
    selected: &BTreeMap<&str, &VaultAttachment>,
) -> Result<(), Error> {
    let entries = preparation::names(directory, MAX_ASSETS).map_err(|_| UNAVAILABLE)?;
    let mut count = selected.len();
    let mut bytes: usize = selected.values().map(|asset| asset.bytes.len()).sum();
    for stored in entries {
        check_digest(&stored)?;
        if let Some(expected) = selected.get(stored.as_str()) {
            let (existing, _) =
                read_asset(directory, &expected.id, &stored)?.ok_or(Error::Conflict)?;
            if &existing != *expected {
                return Err(Error::Conflict);
            }
        } else {
            let file = open_at(directory, OsStr::new(&stored), libc::O_PATH)?;
            let metadata = file.metadata()?;
            preparation::private_file(&metadata, MAX_PDF_BYTES).map_err(|_| UNAVAILABLE)?;
            count += 1;
            bytes += metadata.len() as usize;
        }
    }
    if count > MAX_ASSETS {
        return Err(Error::Rejected(
            "Vault has reached the 256-attachment limit",
        ));
    }
    if bytes > MAX_CATALOG_BYTES {
        return Err(Error::Rejected("Vault attachments exceed 16 MiB"));
    }
    Ok(())
}

fn verify_publication(
    directory: &File,
    name: &str,
    asset: &VaultAttachment,
    pinned: &File,
) -> Result<(), Error> {
    directory.sync_all().map_err(Error::PublicationUncertain)?;
    let (observed, reopened) = read_asset(directory, &asset.id, name)
        .map_err(|_| uncertain())?
        .ok_or_else(uncertain)?;
    if observed != *asset
        || preparation::file_identity(&reopened.metadata().map_err(|_| uncertain())?)
            != preparation::file_identity(&pinned.metadata().map_err(|_| uncertain())?)
    {
        return Err(uncertain());
    }
    preparation::named_matches(directory, name, pinned).map_err(|_| uncertain())
}

impl Vault {
    /// Preflight the complete selection before storing any asset. An I/O error
    /// partway through can leave reusable, content-addressed bytes; callers must
    /// wait for success before inserting references into the note.
    pub fn publish_attachments(&self, selection: &[PreparedAttachment]) -> Result<(), Error> {
        if selection.is_empty() || selection.len() > MAX_SELECTION {
            return Err(Error::Rejected("Choose up to 16 attachments"));
        }
        let selected = selection
            .iter()
            .map(|file| {
                let asset = file.attachment();
                Ok((key(&asset.id)?, asset))
            })
            .collect::<Result<BTreeMap<_, _>, Error>>()?;
        let folder = directory(self, true)?.ok_or(UNAVAILABLE)?;
        folder
            .try_lock()
            .map_err(|_| Error::Rejected("Another attachment is being saved"))?;
        let result = (|| {
            check_catalog(&folder, &selected)?;
            for (name, asset) in selected {
                publish(&folder, name, asset)?;
            }
            let latest = directory(self, false)
                .map_err(|_| uncertain())?
                .ok_or_else(uncertain)?;
            if preparation::file_identity(&latest.metadata().map_err(|_| uncertain())?)
                != preparation::file_identity(&folder.metadata().map_err(|_| uncertain())?)
            {
                return Err(uncertain());
            }
            Ok(())
        })();
        let _ = folder.unlock();
        result
    }

    /// Read only a canonical digest in this vault's private attachment store.
    pub fn read_attachment(&self, id: &str) -> Result<Option<VaultAttachment>, Error> {
        let name = key(id)?;
        let Some(folder) = directory(self, false)? else {
            return Ok(None);
        };
        let asset = read_asset(&folder, id, name)?.map(|(asset, _)| asset);
        let latest = directory(self, false)?.ok_or(Error::Conflict)?;
        if preparation::file_identity(&latest.metadata()?)
            != preparation::file_identity(&folder.metadata()?)
        {
            return Err(Error::Conflict);
        }
        Ok(asset)
    }

    /// Create a copy under a fresh OS-selected destination, without replacement.
    pub fn export_attachment(&self, name: &str, asset: &VaultAttachment) -> Result<(), Error> {
        let extension = std::path::Path::new(name)
            .extension()
            .and_then(OsStr::to_str)
            .map(str::to_ascii_lowercase);
        if name.len() > 255
            || !valid_relative_components(name, 1)
            || !matches!(
                (extension.as_deref(), asset.mime),
                (Some("png"), "image/png")
                    | (Some("jpg" | "jpeg"), "image/jpeg")
                    | (Some("webp"), "image/webp")
                    | (Some("pdf"), "application/pdf")
            )
            || self.display_root.components().any(|component| {
                component
                    .as_os_str()
                    .to_str()
                    .is_some_and(|part| EXCLUDED_DIRECTORIES.contains(&part))
            })
        {
            return Err(Error::Rejected(
                "Choose a public folder and a matching attachment name",
            ));
        }
        publish_new(&self.directory, name, asset)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    const SOURCE: &[u8] = b"%PDF-1.7\r\n1 0 obj\r\n<< /Type /Catalog >>\r\nendobj\r\n%%EOF\r\n";
    // Same 4×3 RGB image as tests/unit/web-assets-fixtures.ts.
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x04\0\0\0\x03\x08\x02\0\0\0\x3b\x96\x39\x91\0\0\0\x14IDATx\x9cc\x14O^\xc3\0\x03L\x0cH\0\x85\x03\0*\x85\x01,\x07\xc9,\x57\0\0\0\0IEND\xaeB\x60\x82";

    fn fixture() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "pn-vault-attachments-{}",
            crate::random_id().unwrap()
        ));
        fs::create_dir_all(path.join("vault")).unwrap();
        path
    }

    #[test]
    fn exact_attachment_copy_and_duplicate_survive_reauthorized_vault() {
        let root = fixture();
        let original = root.join("original.pdf");
        fs::write(&original, SOURCE).unwrap();
        let vault_dir = root.join("vault");
        let vault = Vault::select_authorized(&vault_dir).unwrap();
        let selection = prepare_attachments(std::slice::from_ref(&original)).unwrap();
        assert_eq!(selection[0].name, "original.pdf");
        assert_eq!(selection[0].attachment.mime, "application/pdf");
        vault.publish_attachments(&selection).unwrap();
        vault.publish_attachments(&selection).unwrap();
        let reopened = Vault::select_authorized(&vault_dir).unwrap();
        let id = &selection[0].attachment.id;
        let observed = reopened.read_attachment(id).unwrap().unwrap();
        assert_eq!(observed, selection[0].attachment);
        assert_eq!(observed.bytes, SOURCE);
        assert_eq!(fs::read(original).unwrap(), SOURCE);
    }

    #[test]
    fn invalid_picker_inputs_and_unowned_lookup_make_no_vault_changes() {
        let root = fixture();
        let vault_dir = root.join("vault");
        let vault = Vault::select_authorized(&vault_dir).unwrap();
        let bad = root.join("fake.pdf");
        fs::write(&bad, b"<svg></svg>").unwrap();
        assert!(prepare_attachments(std::slice::from_ref(&bad)).is_err());

        let regular = root.join("original.pdf");
        fs::write(&regular, SOURCE).unwrap();
        let alias = root.join("alias.pdf");
        symlink(&regular, &alias).unwrap();
        assert!(prepare_attachments(&[alias]).is_err());
        assert!(vault.read_attachment("../../unowned").is_err());
        let valid = format!("sha256:{}", "a".repeat(64));
        assert!(vault.read_attachment(&valid).unwrap().is_none());
        assert_eq!(fs::read_dir(vault_dir).unwrap().count(), 0);
    }

    #[test]
    fn occupied_wrong_digest_is_preserved_and_refused() {
        let root = fixture();
        let vault_dir = root.join("vault");
        let original = root.join("original.pdf");
        fs::write(&original, SOURCE).unwrap();
        let selection = prepare_attachments(&[original]).unwrap();
        let image = root.join("image.PNG");
        fs::write(&image, PNG).unwrap();
        let mut image_selection = prepare_attachments(&[image]).unwrap();
        let image_id = image_selection[0].attachment().id.clone();
        let vault = Vault::select_authorized(&vault_dir).unwrap();
        directory(&vault, true).unwrap().unwrap();
        let id = &selection[0].attachment.id;
        let occupied = vault_dir
            .join(PRIVATE_STORAGE[0])
            .join(PRIVATE_STORAGE[1])
            .join(key(id).unwrap());
        let external_bytes = b"%PDF-1.6\n%%EOF\n";
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&occupied)
            .unwrap()
            .write_all(external_bytes)
            .unwrap();
        assert!(matches!(vault.read_attachment(id), Err(Error::Conflict)));
        image_selection.extend(selection);
        assert!(matches!(
            vault.publish_attachments(&image_selection),
            Err(Error::Conflict)
        ));
        assert_eq!(fs::read(occupied).unwrap(), external_bytes);
        assert!(vault.read_attachment(&image_id).unwrap().is_none());
    }

    #[test]
    fn image_bytes_and_pdf_in_one_batch_are_usable_only_in_the_authorized_vault() {
        let root = fixture();
        let image = root.join("image.PNG");
        let pdf = root.join("original.pdf");
        fs::write(&image, PNG).unwrap();
        fs::write(&pdf, SOURCE).unwrap();
        let selection = prepare_attachments(&[image, pdf]).unwrap();
        let vault_dir = root.join("vault");
        let other_dir = root.join("other");
        fs::create_dir(&other_dir).unwrap();
        Vault::select_authorized(&vault_dir)
            .unwrap()
            .publish_attachments(&selection)
            .unwrap();
        let reopened = Vault::select_authorized(&vault_dir).unwrap();
        let other = Vault::select_authorized(&other_dir).unwrap();
        for (expected, prepared) in [PNG, SOURCE].into_iter().zip(&selection) {
            let id = &prepared.attachment().id;
            assert_eq!(
                reopened.read_attachment(id).unwrap().unwrap().bytes,
                expected
            );
            assert!(other.read_attachment(id).unwrap().is_none());
        }
        let image = reopened
            .read_attachment(selection[0].attachment().id())
            .unwrap()
            .unwrap();
        assert!(other.export_attachment("../escaped.png", &image).is_err());
        assert!(other.export_attachment("image.svg", &image).is_err());
        other.export_attachment("image.png", &image).unwrap();
        assert!(matches!(
            other.export_attachment("image.png", &image),
            Err(Error::Conflict)
        ));
        assert_eq!(fs::read(other_dir.join("image.png")).unwrap(), PNG);
    }

    #[test]
    fn picker_limit_and_symlinked_private_catalog_are_refused() {
        let root = fixture();
        let oversized = root.join("oversized.pdf");
        File::create(&oversized)
            .unwrap()
            .set_len(MAX_PDF_BYTES as u64 + 1)
            .unwrap();
        assert!(prepare_attachments(&[oversized]).is_err());
        let original = root.join("original.pdf");
        fs::write(&original, SOURCE).unwrap();
        let selection = prepare_attachments(&[original]).unwrap();
        let vault_dir = root.join("vault");
        let outside = root.join("outside");
        fs::create_dir(&outside).unwrap();
        symlink(&outside, vault_dir.join(PRIVATE_STORAGE[0])).unwrap();
        let vault = Vault::select_authorized(&vault_dir).unwrap();
        assert!(vault.read_attachment(&selection[0].attachment.id).is_err());
        assert!(vault.publish_attachments(&selection).is_err());
        assert_eq!(fs::read_dir(outside).unwrap().count(), 0);
    }

    #[test]
    fn attachments_require_a_live_note_grant_from_the_same_vault_selection() {
        let root = fixture();
        let vault_dir = root.join("vault");
        let note = vault_dir.join("note.md");
        let module = vault_dir.join("widget.tsx");
        fs::write(&note, "# Note\n").unwrap();
        fs::write(&module, "export const widget = 1;\n").unwrap();
        let vault = Vault::select_authorized(&vault_dir).unwrap();
        let same_path = Vault::select_authorized(&vault_dir).unwrap();
        let mut store = crate::Store::default();
        let documents = store
            .open_vault(&vault, &["note.md".into(), "widget.tsx".into()])
            .unwrap();
        let loose = store.open(&[note]).unwrap();
        assert!(store.authorize_vault_note(&vault, &documents[0].id).is_ok());
        assert!(store
            .authorize_vault_note(&vault, &documents[1].id)
            .is_err());
        assert!(store
            .authorize_vault_note(&same_path, &documents[0].id)
            .is_err());
        assert!(store.authorize_vault_note(&vault, &loose[0].id).is_err());
        store.close(&documents[0].id).unwrap();
        assert!(store
            .authorize_vault_note(&vault, &documents[0].id)
            .is_err());
    }
}
