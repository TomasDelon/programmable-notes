use super::{
    names, open_at, valid_relative_components, validate_source_path, DirectoryStamp, Vault, Walk,
};
use crate::{
    directory_subject::mount_id, linux::AuthorizedFile, preparation, Error, MAX_DOCUMENTS,
    MAX_SOURCE_BYTES, MAX_TOTAL_BYTES,
};
use std::{
    collections::{hash_map::Entry, HashMap},
    ffi::{CString, OsStr},
    fs::File,
    io::{self, ErrorKind},
    os::{fd::AsRawFd, unix::fs::MetadataExt},
    path::Path,
};

const PRIVATE_ROOT: &str = ".programmable-notes";
const STAGE_PREFIX: &str = "source-import-";
const MAX_RETAINED_STAGES: usize = 8;

pub struct PreparedFolderImport {
    folder: String,
    files: Vec<(String, String)>,
}

pub struct ImportedFolder {
    pub folder: String,
    pub paths: Vec<String>,
}

impl PreparedFolderImport {
    /// Called only with a directory chosen in the editor's native picker.
    pub fn from_selection(path: &Path) -> Result<Self, Error> {
        let folder = path
            .file_name()
            .and_then(OsStr::to_str)
            .filter(|name| valid_relative_components(name, 1))
            .ok_or(Error::Rejected("Choose a named local source folder"))?;
        let source = Vault::select_authorized(path)?;
        let files = read_sources(&source, folder)?;
        Ok(Self {
            folder: folder.into(),
            files,
        })
    }
}

fn read_sources(vault: &Vault, folder: &str) -> Result<Vec<(String, String)>, Error> {
    let mut files = Vec::new();
    let mut bytes = 0;
    Walk {
        entries: 0,
        source_only: true,
    }
    .visit(&vault.directory, Path::new(""), 0, &mut |entry| {
        if files.len() == MAX_DOCUMENTS {
            return Err(Error::Rejected("Folder exceeds 32 source file limit"));
        }
        let destination_path = format!("{folder}/{}", entry.logical_path);
        validate_source_path(&destination_path)?;
        if entry.bytes > MAX_SOURCE_BYTES as u64 {
            return Err(Error::Rejected("File exceeds 500 KB limit"));
        }
        let (_, source) = AuthorizedFile::select_anchored(
            entry.directory.try_clone()?,
            entry.name,
            vault.display_root.join(entry.logical_path),
            entry.pinned,
        )?;
        bytes += source.len();
        if bytes > MAX_TOTAL_BYTES {
            return Err(Error::Rejected("Folder exceeds 8 MiB source limit"));
        }
        files.push((destination_path, source));
        Ok(())
    })?;
    if files.is_empty() {
        return Err(Error::Rejected("Choose a folder containing source files"));
    }
    Ok(files)
}

fn mkdir(parent: &File, name: &CString) -> io::Result<()> {
    // The parent is pinned and the name is a single validated component.
    if unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn private_child(parent: &File, name: &str) -> Result<File, Error> {
    let directory = open_at(parent, OsStr::new(name), libc::O_RDONLY | libc::O_DIRECTORY)?;
    preparation::private_directory(&directory.metadata()?)
        .and_then(|_| preparation::named_matches(parent, name, &directory))
        .map_err(|_| Error::Rejected("Private folder import storage is unavailable"))?;
    if mount_id(&directory, libc::STATX_MNT_ID)? != mount_id(parent, libc::STATX_MNT_ID)? {
        return Err(Error::Rejected("Folder import storage is on another mount"));
    }
    Ok(directory)
}

fn create_stage(vault: &Vault) -> Result<(File, String, Vault), Error> {
    let parent = &vault.directory;
    let private_name = CString::new(PRIVATE_ROOT).expect("Fixed private name");
    match mkdir(parent, &private_name) {
        Ok(()) => parent.sync_all()?,
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.into()),
    }
    let private = private_child(parent, PRIVATE_ROOT)?;
    // Serialize this bounded allocation across application instances. The
    // held descriptor belongs to the fixed, verified private directory.
    private
        .try_lock()
        .map_err(|_| Error::Rejected("Another source folder is being prepared"))?;
    preparation::named_matches(parent, PRIVATE_ROOT, &private)
        .map_err(|_| Error::Rejected("Private folder import storage is unavailable"))?;
    let retained = names(&private, &mut 0)?
        .iter()
        .filter(|name| name.as_encoded_bytes().starts_with(STAGE_PREFIX.as_bytes()))
        .count();
    if retained >= MAX_RETAINED_STAGES {
        return Err(Error::Rejected("Private folder import storage is full"));
    }
    let stage_name = format!("{STAGE_PREFIX}{}", crate::random_id()?);
    mkdir(
        &private,
        &CString::new(stage_name.as_str()).expect("Generated private name"),
    )?;
    let directory = private_child(&private, &stage_name)?;
    private.sync_all()?;
    private.unlock()?;
    Ok((
        private,
        stage_name.clone(),
        Vault::from_directory(
            directory,
            vault.display_root.join(PRIVATE_ROOT).join(stage_name),
        ),
    ))
}

struct StagedSources<'a> {
    directories: HashMap<&'a str, File>,
    files: Vec<(&'a str, File)>,
}

fn stage_sources<'a>(
    stage: &Vault,
    prepared: &'a PreparedFolderImport,
) -> Result<StagedSources<'a>, Error> {
    let mut directories = HashMap::new();
    let mut files = Vec::new();
    for (path, source) in &prepared.files {
        let (_, relative) = path
            .split_once('/')
            .expect("Prepared paths include their folder");
        let mut components = relative.split('/');
        let file_name = components.next_back().expect("Prepared paths have a file");
        let mut parent = stage.directory.try_clone()?;
        let mut prefix_len = 0;
        for component in components {
            prefix_len += component.len();
            let directory = match directories.entry(&relative[..prefix_len]) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => {
                    let name = CString::new(component).expect("Prepared names exclude NUL");
                    mkdir(&parent, &name)?;
                    let directory = private_child(&parent, component)?;
                    parent.sync_all()?;
                    entry.insert(directory)
                }
            };
            parent = directory.try_clone()?;
            prefix_len += 1;
        }
        let name = OsStr::new(file_name);
        let mut file = AuthorizedFile::missing_anchored(
            parent.try_clone()?,
            name,
            stage.display_root.join(relative),
        )?;
        if !file.write(source)? {
            return Err(Error::Rejected("A prepared source could not be synced"));
        }
        let pinned = open_at(&parent, name, libc::O_PATH)?;
        let current = pinned.metadata()?;
        let written = &file.snapshot.as_ref().ok_or(Error::Conflict)?.metadata;
        if preparation::file_identity(&current) != preparation::file_identity(written) {
            return Err(Error::Conflict);
        }
        files.push((relative, pinned));
    }
    stage.directory.sync_all()?;
    Ok(StagedSources { directories, files })
}

impl StagedSources<'_> {
    fn verify(&self, stage: &Vault, prepared: &PreparedFolderImport) -> Result<(), Error> {
        if read_sources(stage, &prepared.folder)? != prepared.files
            || stage.inventory()?.len() != self.files.len() + self.directories.len()
        {
            return Err(Error::Conflict);
        }
        let mount = mount_id(&stage.directory, libc::STATX_MNT_ID)?;
        for (path, directory) in &self.directories {
            let (parent, name) = stage.resolve_folder_parent(path)?;
            preparation::named_matches(&parent, name, directory)
                .and_then(|_| preparation::private_directory(&directory.metadata()?))
                .map_err(|_| Error::Conflict)?;
            if mount_id(directory, libc::STATX_MNT_ID)? != mount {
                return Err(Error::Conflict);
            }
        }
        for (path, file) in &self.files {
            let (parent, name) = stage.resolve_parent(path)?;
            let name = name.to_str().expect("Prepared names are UTF-8");
            preparation::named_matches(&parent, name, file)
                .and_then(|_| preparation::private_file(&file.metadata()?, MAX_SOURCE_BYTES))
                .map_err(|_| Error::Conflict)?;
        }
        Ok(())
    }
}

fn uncertain(reason: &str) -> Error {
    Error::PublicationUncertain(io::Error::other(reason))
}

impl Vault {
    /// Publish one complete source tree. No occupying file or directory can be
    /// overwritten. Any ambiguous final placement must be inspected by the caller.
    pub fn publish_folder_import(
        &self,
        prepared: PreparedFolderImport,
    ) -> Result<ImportedFolder, Error> {
        self.publish_folder_import_with(prepared, || {}, |result| result)
    }

    fn publish_folder_import_with(
        &self,
        prepared: PreparedFolderImport,
        before_rename: impl FnOnce(),
        check_sync: impl FnOnce(io::Result<()>) -> io::Result<()>,
    ) -> Result<ImportedFolder, Error> {
        let (target, leaf) = self.resolve_folder_parent(&prepared.folder)?;
        match open_at(&target, OsStr::new(leaf), libc::O_PATH) {
            Ok(_) => return Err(Error::Conflict),
            Err(Error::Io(error)) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let (private, stage_name, stage) = create_stage(self)?;
        let staged = stage_sources(&stage, &prepared)
            .map_err(|_| Error::Rejected("The folder could not be prepared safely"))?;
        let source_name = CString::new(stage_name.as_str()).expect("Generated private name");
        let target_name = CString::new(leaf).map_err(|_| Error::Rejected("Invalid folder name"))?;
        let metadata = target.metadata()?;
        let _permit = crate::relocation::permit_endpoint(
            &target,
            (metadata.dev(), metadata.ino(), &target_name),
            None,
        )?;
        before_rename();
        preparation::named_matches(&target, PRIVATE_ROOT, &private)
            .and_then(|_| preparation::named_matches(&private, &stage_name, &stage.directory))
            .map_err(|_| Error::Rejected("Prepared folder custody changed"))?;
        let stamp = DirectoryStamp::read(&stage.directory)?;
        staged
            .verify(&stage, &prepared)
            .and_then(|_| stamp.check(&stage.directory))
            .map_err(|_| Error::Rejected("Prepared folder contents changed"))?;
        preparation::named_matches(&target, PRIVATE_ROOT, &private)
            .and_then(|_| preparation::named_matches(&private, &stage_name, &stage.directory))
            .map_err(|_| Error::Rejected("Prepared folder custody changed"))?;
        // Both parents are pinned, the stage is app-private, and the public
        // destination is never replaced, even if an occupant just appeared.
        if unsafe {
            libc::renameat2(
                private.as_raw_fd(),
                source_name.as_ptr(),
                target.as_raw_fd(),
                target_name.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        } < 0
        {
            let error = io::Error::last_os_error();
            return Err(if error.kind() == ErrorKind::AlreadyExists {
                Error::Conflict
            } else {
                Error::PublicationUncertain(error)
            });
        }
        check_sync(target.sync_all().and_then(|()| private.sync_all()))
            .map_err(Error::PublicationUncertain)?;
        staged
            .verify(&stage, &prepared)
            .map_err(|_| uncertain("Imported folder contents could not be verified"))?;
        preparation::named_matches(&target, leaf, &stage.directory)
            .map_err(|_| uncertain("Imported folder could not be verified"))?;
        Ok(ImportedFolder {
            folder: prepared.folder,
            paths: prepared.files.into_iter().map(|(path, _)| path).collect(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink, path::PathBuf};

    struct Fixture {
        root: PathBuf,
        source: PathBuf,
        target: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir()
                .join(format!("pn-folder-import-{}", crate::random_id().unwrap()));
            let source = root.join("Course");
            let target = root.join("vault");
            fs::create_dir_all(source.join("examples")).unwrap();
            fs::create_dir(&target).unwrap();
            fs::write(
                source.join("lesson.mdx"),
                "\u{feff}import Widget from './examples/Widget'\r\n\r\n<Widget />\r\n",
            )
            .unwrap();
            fs::write(
                source.join("examples/Widget.tsx"),
                "export default () => null\r\n",
            )
            .unwrap();
            Self {
                root,
                source,
                target,
            }
        }

        fn prepare(&self) -> PreparedFolderImport {
            PreparedFolderImport::from_selection(&self.source).unwrap()
        }

        fn vault(&self) -> Vault {
            Vault::select_authorized(&self.target).unwrap()
        }

        fn stages(&self) -> Vec<PathBuf> {
            fs::read_dir(self.target.join(PRIVATE_ROOT))
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .collect()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.root).unwrap();
        }
    }

    #[test]
    fn imports_complete_tree_with_exact_bytes_and_relative_names() {
        let f = Fixture::new();
        fs::write(f.source.join("Widget.tsx"), "export const sibling = true;").unwrap();
        fs::create_dir(f.source.join("empty")).unwrap();
        let result = f.vault().publish_folder_import(f.prepare()).unwrap();
        assert_eq!(result.folder, "Course");
        assert_eq!(
            result.paths,
            [
                "Course/Widget.tsx",
                "Course/examples/Widget.tsx",
                "Course/lesson.mdx"
            ]
        );
        for path in result.paths {
            assert_eq!(
                fs::read(f.target.join(&path)).unwrap(),
                fs::read(f.root.join(&path)).unwrap()
            );
        }
        assert!(!f.target.join("Course/empty").exists());
        assert!(f.stages().is_empty());
    }

    #[test]
    fn refuses_unsupported_inputs_before_the_vault_is_touched() {
        let f = Fixture::new();
        fs::write(f.source.join("examples/invalid.ts"), [0xff]).unwrap();
        assert!(PreparedFolderImport::from_selection(&f.source).is_err());
        let other = f.root.join("Materials");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("image.png"), [0]).unwrap();
        assert!(matches!(
            PreparedFolderImport::from_selection(&other),
            Err(Error::Rejected(_))
        ));
        let linked = f.root.join("Linked");
        fs::create_dir(&linked).unwrap();
        symlink(&f.source, linked.join("external")).unwrap();
        assert!(matches!(
            PreparedFolderImport::from_selection(&linked),
            Err(Error::Rejected(_))
        ));
        let too_deep = f.root.join("Deep");
        let parent = (0..16).fold(too_deep.clone(), |current, _| current.join("next"));
        fs::create_dir_all(&parent).unwrap();
        fs::write(parent.join("note.md"), "Source").unwrap();
        assert!(matches!(
            PreparedFolderImport::from_selection(&too_deep),
            Err(Error::Rejected(_))
        ));
        assert_eq!(fs::read_dir(&f.target).unwrap().count(), 0);
    }

    #[test]
    fn existing_or_late_top_level_occupant_is_never_merged_or_replaced() {
        let f = Fixture::new();
        let occupant = f.target.join("Course");
        let vault = f.vault();
        let result = vault.publish_folder_import_with(
            f.prepare(),
            || {
                fs::create_dir(&occupant).unwrap();
                fs::write(occupant.join("lesson.mdx"), "Existing bytes").unwrap();
            },
            |result| result,
        );
        assert!(matches!(result, Err(Error::Conflict)));
        assert_eq!(
            fs::read(occupant.join("lesson.mdx")).unwrap(),
            b"Existing bytes"
        );
        assert_eq!(fs::read_dir(&occupant).unwrap().count(), 1);
        assert!(matches!(
            vault.publish_folder_import(f.prepare()),
            Err(Error::Conflict)
        ));
        assert_eq!(f.stages().len(), 1);
    }

    #[test]
    fn replaced_private_stage_never_publishes_the_substitute() {
        let f = Fixture::new();
        let result = f.vault().publish_folder_import_with(
            f.prepare(),
            || {
                let staged = f.stages().pop().unwrap();
                fs::rename(
                    &staged,
                    f.target.join(PRIVATE_ROOT).join("retained-original"),
                )
                .unwrap();
                fs::create_dir(&staged).unwrap();
                fs::write(staged.join("replacement.md"), "Other bytes").unwrap();
            },
            |result| result,
        );
        assert!(matches!(
            result,
            Err(Error::Rejected("Prepared folder custody changed"))
        ));
        assert!(!f.target.join("Course").exists());
    }

    #[test]
    fn reports_unknown_after_rename_when_sync_result_cannot_be_confirmed() {
        let f = Fixture::new();
        let result = f.vault().publish_folder_import_with(
            f.prepare(),
            || {},
            |_| Err(io::Error::other("Injected loss of sync acknowledgement")),
        );
        assert!(matches!(result, Err(Error::PublicationUncertain(_))));
        assert_eq!(
            fs::read(f.target.join("Course/lesson.mdx")).unwrap(),
            fs::read(f.source.join("lesson.mdx")).unwrap()
        );
        assert!(f.stages().is_empty());
    }

    #[test]
    fn refuses_same_byte_hard_link_substitution_before_publication() {
        let f = Fixture::new();
        let result = f.vault().publish_folder_import_with(
            f.prepare(),
            || {
                let file = f.stages()[0].join("examples/Widget.tsx");
                fs::rename(&file, f.root.join("retained-widget.tsx")).unwrap();
                fs::hard_link(f.source.join("examples/Widget.tsx"), file).unwrap();
            },
            |result| result,
        );
        assert!(matches!(
            result,
            Err(Error::Rejected("Prepared folder contents changed"))
        ));
        assert!(!f.target.join("Course").exists());
    }

    #[test]
    fn reports_unknown_if_published_nested_file_changes_before_confirmation() {
        let f = Fixture::new();
        let result = f.vault().publish_folder_import_with(
            f.prepare(),
            || {},
            |result| {
                let file = f.target.join("Course/examples/Widget.tsx");
                let original = fs::read(&file).unwrap();
                fs::rename(&file, f.root.join("retained-widget.tsx")).unwrap();
                fs::write(file, original).unwrap();
                result
            },
        );
        assert!(matches!(result, Err(Error::PublicationUncertain(_))));
        assert!(f.target.join("Course/lesson.mdx").exists());
    }
}
