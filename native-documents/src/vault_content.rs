//! Bounded, read-only observations from a user-selected vault.
use crate::{
    linux::AuthorizedFile,
    preparation::file_identity,
    vault::{open_at, validate_source_paths},
    Error, Vault,
};
use serde::Serialize;
use std::os::unix::fs::MetadataExt;

const MAX_BATCH_PATHS: usize = 8;
const MAX_BATCH_SOURCE_BYTES: usize = 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum VaultSourceEntry {
    Read {
        path: String,
        source: String,
        revision: String,
    },
    Unavailable {
        path: String,
    },
}

#[derive(Debug, Serialize)]
pub struct VaultSourceBatch {
    pub entries: Vec<VaultSourceEntry>,
    pub consumed: usize,
}

impl Vault {
    /// Each returned entry consumes its requested path, including unavailable
    /// observations. A source that exceeds the remaining batch allowance stays
    /// at the head of the caller's next batch.
    pub fn read_sources(&self, paths: &[String]) -> Result<VaultSourceBatch, Error> {
        if paths.is_empty() || paths.len() > MAX_BATCH_PATHS {
            return Err(Error::Rejected("Request one to eight vault source paths"));
        }
        validate_source_paths(paths)?;
        let mut entries = Vec::with_capacity(paths.len());
        let mut bytes = 0;
        for path in paths {
            let entry = match self.read_content(path) {
                Ok((source, revision)) => {
                    if bytes + source.len() > MAX_BATCH_SOURCE_BYTES {
                        break;
                    }
                    bytes += source.len();
                    VaultSourceEntry::Read {
                        path: path.clone(),
                        source,
                        revision,
                    }
                }
                Err(_) => VaultSourceEntry::Unavailable { path: path.clone() },
            };
            entries.push(entry);
        }
        Ok(VaultSourceBatch {
            consumed: entries.len(),
            entries,
        })
    }

    fn read_content(&self, path: &str) -> Result<(String, String), Error> {
        let (file, source) = self.select_source(path)?;
        let revision = self.revalidate_content(path, &file)?;
        Ok((source, revision))
    }

    fn revalidate_content(&self, path: &str, file: &AuthorizedFile) -> Result<String, Error> {
        // Fresh lookup from the selected root, without following a substituted
        // directory or final symlink. Retaining the original parent prevents
        // reuse of its inode number during the comparison.
        let (parent, name) = self.resolve_parent(path)?;
        if file_identity(&parent.metadata()?)
            != file_identity(&file.parent_descriptor().metadata()?)
        {
            return Err(Error::Conflict);
        }
        let current = open_at(&parent, name, libc::O_PATH)?.metadata()?;
        let snapshot = file.snapshot.as_ref().ok_or(Error::Conflict)?;
        let observed = &snapshot.metadata;
        if file_identity(&current) != file_identity(observed)
            || current.mode() != observed.mode()
            || current.size() != observed.size()
            || (current.mtime(), current.mtime_nsec()) != (observed.mtime(), observed.mtime_nsec())
            || (current.ctime(), current.ctime_nsec()) != (observed.ctime(), observed.ctime_nsec())
        {
            return Err(Error::Conflict);
        }
        Ok(snapshot.digest.iter().map(|b| format!("{b:02x}")).collect())
    }
}

#[cfg(test)]
mod tests {
    use crate::Vault;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn vault_content_checks_the_named_file_and_parent_after_reading() {
        let root =
            std::env::temp_dir().join(format!("pn-content-scope-{}", crate::random_id().unwrap()));
        let path = root.join("vault/nested/note.md");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::create_dir(root.join("outside")).unwrap();
        fs::write(root.join("outside/note.md"), "outside canary").unwrap();
        fs::write(&path, "original").unwrap();
        let vault = Vault::select_authorized(&root.join("vault")).unwrap();
        let name = "nested/note.md";
        let (captured, bytes) = vault.select_source(name).unwrap();
        fs::rename(&path, root.join("vault/nested/old.md")).unwrap();
        fs::write(&path, &bytes).unwrap();
        assert!(vault.revalidate_content(name, &captured).is_err());
        fs::create_dir(root.join("vault/substitute")).unwrap();
        fs::hard_link(&path, root.join("vault/substitute/note.md")).unwrap();
        let (captured, _) = vault.select_source(name).unwrap();
        assert!(vault.revalidate_content(name, &captured).is_ok());
        fs::rename(root.join("vault/nested"), root.join("vault/moved")).unwrap();
        fs::rename(root.join("vault/substitute"), root.join("vault/nested")).unwrap();
        assert!(vault.revalidate_content(name, &captured).is_err());
        fs::rename(root.join("vault/nested"), root.join("vault/replacement")).unwrap();
        symlink(root.join("outside"), root.join("vault/nested")).unwrap();
        assert!(vault.revalidate_content(name, &captured).is_err());
        assert_eq!(
            fs::read(root.join("outside/note.md")).unwrap(),
            b"outside canary"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
