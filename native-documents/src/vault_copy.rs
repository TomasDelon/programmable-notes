//! One grant-free, create-only conflict copy and bounded readback within the selected vault.
use crate::{
    vault::validate_source_path, CopyAction, CopyContents, CopyOutcome, CopyRefusal, Error, Vault,
    MAX_SOURCE_BYTES,
};
use sha2::{Digest, Sha256};

pub(super) struct Attempt {
    id: u64,
    path: String,
    digest: [u8; 32],
    publication_uncertain: bool,
    readback: Readback,
}

enum Readback {
    NotDispatched,
    Refused,
    Destination,
}

impl Vault {
    pub(super) fn can_start_copy(
        &self,
        id: u64,
    ) -> Result<bool, crate::copy_journal::JournalError> {
        let slot = self
            .copy_attempt
            .lock()
            .map_err(|_| crate::copy_journal::JournalError::Unavailable)?;
        Ok(id
            > self
                .copy_refused_through
                .load(std::sync::atomic::Ordering::SeqCst)
            && slot
                .as_ref()
                .is_none_or(|previous| id > previous.id && !previous.publication_uncertain))
    }
    pub(super) fn inspect_copy_contents(&self, path: &str, expected: &str) -> CopyContents {
        self.inspect_copy_contents_bound(path, expected, None)
    }

    pub(super) fn inspect_copy_contents_bound(
        &self,
        path: &str,
        expected: &str,
        parent: Option<crate::preparation::FileIdentity>,
    ) -> CopyContents {
        let parent_matches = |file: &crate::linux::AuthorizedFile| {
            file.endpoint().is_ok_and(|endpoint| {
                parent.is_none_or(|p| (endpoint.0, endpoint.1) == (p.device, p.inode))
            })
        };
        let (target, actual) = match self.select_source(path) {
            Ok(selected) => selected,
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                if parent.is_none()
                    || self.prepare_create(path).is_ok_and(|entry| {
                        parent_matches(&entry) && matches!(entry.entry_exists(), Ok(false))
                    })
                {
                    return CopyContents::Absent;
                }
                return CopyContents::Unavailable;
            }
            Err(_) => return CopyContents::Unavailable,
        };
        if !parent_matches(&target) {
            return CopyContents::Unavailable;
        }
        #[cfg(test)]
        tests::after_read();
        // A vault remains bound to its directory after that directory is renamed.
        // Both bounded reads and the final name check resolve from the retained root.
        let revalidate = || -> Result<(), Error> {
            let first = target.snapshot.as_ref().ok_or(Error::Conflict)?;
            let (second, _) = self.select_source(path)?;
            if second.endpoint()? != target.endpoint()? {
                return Err(Error::Conflict);
            }
            first.validate_observed_match(second.snapshot.as_ref().ok_or(Error::Conflict)?)?;
            let current = self.prepare_create(path)?;
            if current.endpoint()? != target.endpoint()? {
                return Err(Error::Conflict);
            }
            current.validate_observed_name(first)
        };
        if revalidate().is_err() {
            return CopyContents::Unavailable;
        }
        if actual == expected {
            CopyContents::Match
        } else {
            CopyContents::Different
        }
    }
    pub fn conflict_copy(
        &self,
        operation_id: u64,
        path: &str,
        source: &str,
        action: CopyAction,
    ) -> CopyOutcome {
        self.conflict_copy_bound(operation_id, path, source, action, None)
    }

    pub(super) fn conflict_copy_bound(
        &self,
        operation_id: u64,
        path: &str,
        source: &str,
        action: CopyAction,
        parent: Option<crate::preparation::FileIdentity>,
    ) -> CopyOutcome {
        let inspect = action == CopyAction::Inspect;
        if operation_id == 0
            || operation_id > (1u64 << 53) - 1
            || validate_source_path(path).is_err()
            || source.len() > MAX_SOURCE_BYTES
        {
            return CopyOutcome::Refused {
                code: CopyRefusal::Rejected,
            };
        }
        let Ok(mut slot) = self.copy_attempt.lock() else {
            return CopyOutcome::Uncertain;
        };
        let digest: [u8; 32] = Sha256::digest(source.as_bytes()).into();
        if let Some(attempt) = slot.as_mut() {
            // Never replay a publication. A rejected replay says nothing about whether
            // the original request committed. Only exact, current attempts can be inspected.
            if operation_id < attempt.id {
                return CopyOutcome::Uncertain;
            }
            if operation_id == attempt.id {
                if !inspect || attempt.path != path || attempt.digest != digest {
                    return CopyOutcome::Uncertain;
                }
                let contents = match attempt.readback {
                    Readback::NotDispatched => CopyContents::NotDispatched,
                    Readback::Refused => CopyContents::Refused,
                    Readback::Destination => self.inspect_copy_contents(path, source),
                };
                if contents != CopyContents::Unavailable {
                    attempt.publication_uncertain = false;
                }
                return CopyOutcome::Inspected { contents };
            }
            if attempt.publication_uncertain {
                return CopyOutcome::Uncertain;
            }
        }
        if operation_id
            <= self
                .copy_refused_through
                .load(std::sync::atomic::Ordering::SeqCst)
        {
            return CopyOutcome::Uncertain;
        }
        // Inspection overtaking an undelivered publish retires its sequence without
        // reading a caller-chosen path. A later delivery cannot create the copy.
        let attempt = slot.insert(Attempt {
            id: operation_id,
            path: path.into(),
            digest,
            publication_uncertain: false,
            readback: if inspect {
                Readback::NotDispatched
            } else {
                Readback::Destination
            },
        });
        if inspect {
            return CopyOutcome::Inspected {
                contents: CopyContents::NotDispatched,
            };
        }
        let result = self.prepare_create(path).and_then(|mut target| {
            let endpoint = target.endpoint()?;
            if parent.is_some_and(|expected| {
                (expected.device, expected.inode) != (endpoint.0, endpoint.1)
            }) {
                return Err(Error::Rejected("Copy destination parent changed"));
            }
            target.write(source)
        });
        #[cfg(test)]
        let result = tests::publication_result(result);
        let outcome = match result {
            Ok(durable) => CopyOutcome::Created {
                durability_warning: !durable,
            },
            Err(Error::Conflict) => CopyOutcome::Refused {
                code: CopyRefusal::Conflict,
            },
            Err(Error::Io(_)) => CopyOutcome::Refused {
                code: CopyRefusal::Io,
            },
            Err(Error::Rejected(_)) => CopyOutcome::Refused {
                code: CopyRefusal::Rejected,
            },
            Err(_) => {
                attempt.publication_uncertain = true;
                CopyOutcome::Uncertain
            }
        };
        if matches!(outcome, CopyOutcome::Refused { .. }) {
            attempt.readback = Readback::Refused;
        }
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        fs,
        path::PathBuf,
    };

    thread_local! {
        static REPLACE: RefCell<Option<(PathBuf, PathBuf)>> = const { RefCell::new(None) };
        static LOST_PUBLICATION: Cell<bool> = const { Cell::new(false) };
    }
    pub(super) fn after_read() {
        if let Some((replacement, destination)) = REPLACE.take() {
            fs::rename(replacement, destination).unwrap();
        }
    }
    pub(super) fn publication_result(result: Result<bool, Error>) -> Result<bool, Error> {
        if LOST_PUBLICATION.replace(false) && result.is_ok() {
            return Err(Error::PublicationUncertain(
                std::io::Error::from_raw_os_error(libc::EIO),
            ));
        }
        result
    }

    #[test]
    fn conflict_copy_uncertain_publication_and_replaced_name_require_stable_readback() {
        let directory =
            std::env::temp_dir().join(format!("pn-copy-readback-{}", crate::random_id().unwrap()));
        fs::create_dir(&directory).unwrap();
        let vault = Vault::select_authorized(&directory).unwrap();
        LOST_PUBLICATION.set(true);
        let publish = |id, path: &str| vault.conflict_copy(id, path, "mine", CopyAction::Publish);
        let inspect = || vault.conflict_copy(1, "copy.md", "mine", CopyAction::Inspect);
        assert_eq!(publish(1, "copy.md"), CopyOutcome::Uncertain);
        let copy = directory.join("copy.md");
        assert_eq!(fs::read(&copy).unwrap(), b"mine");
        assert_eq!(publish(2, "retry.md"), CopyOutcome::Uncertain);
        let moved = directory.join("replacement.md");
        fs::write(&moved, "theirs").unwrap();
        REPLACE.set(Some((moved, copy.clone())));
        assert_eq!(
            inspect(),
            CopyOutcome::Inspected {
                contents: CopyContents::Unavailable
            }
        );
        assert_eq!(publish(2, "retry.md"), CopyOutcome::Uncertain);
        assert!(!directory.join("retry.md").exists());
        assert_eq!(
            inspect(),
            CopyOutcome::Inspected {
                contents: CopyContents::Different
            }
        );
        assert_eq!(fs::read(copy).unwrap(), b"theirs");
        assert_eq!(
            publish(2, "retry.md"),
            CopyOutcome::Created {
                durability_warning: false
            }
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn conflict_copy_lost_reply_inspection_follows_renamed_vault_and_ignores_display_replacement() {
        let directory =
            std::env::temp_dir().join(format!("pn-copy-root-{}", crate::random_id().unwrap()));
        let display = directory.join("vault");
        let renamed = directory.join("moved");
        fs::create_dir_all(display.join("notes")).unwrap();
        let vault = Vault::select_authorized(&display).unwrap();
        LOST_PUBLICATION.set(true);
        assert_eq!(
            vault.conflict_copy(1, "notes/copy.md", "mine", CopyAction::Publish),
            CopyOutcome::Uncertain
        );
        fs::rename(&display, &renamed).unwrap();
        fs::create_dir_all(display.join("notes")).unwrap();
        let decoy = display.join("notes/copy.md");
        fs::write(&decoy, "decoy").unwrap();
        let inspect = || vault.conflict_copy(1, "notes/copy.md", "mine", CopyAction::Inspect);
        assert_eq!(
            inspect(),
            CopyOutcome::Inspected {
                contents: CopyContents::Match
            }
        );
        fs::write(renamed.join("notes/copy.md"), "another writer").unwrap();
        assert_eq!(
            inspect(),
            CopyOutcome::Inspected {
                contents: CopyContents::Different
            }
        );
        assert_eq!(fs::read(decoy).unwrap(), b"decoy");
        assert_eq!(
            fs::read(renamed.join("notes/copy.md")).unwrap(),
            b"another writer"
        );
        fs::remove_dir_all(directory).unwrap();
    }
}
