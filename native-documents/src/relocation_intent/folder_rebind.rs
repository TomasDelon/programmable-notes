//! All retained grants follow a placed subtree together. The durable folder
//! claim remains active until a separate delivery acknowledgement is proven.
use super::folder_claim::{self, FolderClaim, FolderMoveOutcome, Placement};
use crate::{linux::AuthorizedFile, vault::validate_source_path, Error, Store, Vault};
use std::collections::HashMap;

const STALE: Error = Error::Rejected("Folder move grant bindings are not current");

#[derive(Debug, PartialEq, Eq)]
pub struct ReboundFolderGrant {
    pub grant_id: String,
    pub logical_path: String,
    pub revision: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum FolderRebindOutcome {
    Refused,
    Uncertain,
    /// The Store accepted every binding. The durable claim still blocks writes
    /// and the caller has not acknowledged delivery to the document sessions.
    Rebound {
        grants: Vec<ReboundFolderGrant>,
    },
}

struct StagedGrant {
    result: ReboundFolderGrant,
    before: AuthorizedFile,
}

fn checked_file(
    vault: &Vault,
    previous: &AuthorizedFile,
    path: &str,
) -> Result<AuthorizedFile, Error> {
    let (fresh, _) = vault.select_source(path)?;
    if previous.endpoint()? != fresh.endpoint()? {
        return Err(STALE);
    }
    let baseline = previous.snapshot.as_ref().ok_or(STALE)?;
    let observed = fresh.snapshot.as_ref().ok_or(STALE)?;
    if !baseline.matches(observed) {
        return Err(STALE);
    }
    fresh.validate_observed_name(observed)?;
    Ok(fresh)
}

fn check_current_binding(vault: &Vault, file: &AuthorizedFile, path: &str) -> Result<(), Error> {
    let current = vault.prepare_create(path)?;
    if current.endpoint()? != file.endpoint()? {
        return Err(STALE);
    }
    current.validate_observed_name(file.snapshot.as_ref().ok_or(STALE)?)
}

impl Store {
    fn stage_folder_grants(
        &self,
        vault: &Vault,
        claim: &FolderClaim,
        source: &str,
        destination: &str,
        expected: &[(&str, &str)],
    ) -> Result<Vec<StagedGrant>, Error> {
        if expected.len() > self.grants.len() {
            return Err(STALE);
        }
        let revisions: HashMap<_, _> = expected.iter().copied().collect();
        if revisions.len() != expected.len() {
            return Err(STALE);
        }
        let mut members = Vec::with_capacity(expected.len());
        for (id, grant) in &self.grants {
            if !grant.issued_by(vault) || !folder_claim::under(&grant.logical_path, source) {
                // A raw or differently bound grant into this subtree cannot be
                // silently adopted by another vault's editing reservation.
                folder_claim::check(
                    std::slice::from_ref(claim),
                    grant.file.parent_descriptor(),
                    grant.file.endpoint()?.2,
                )?;
                continue;
            }
            if revisions.get(id.as_str()).copied() != Some(grant.revision.as_str()) {
                return Err(STALE);
            }
            // The Store's save snapshot may precede the publication rename.
            // Compare its inode/digest, then retain a fresh metadata baseline.
            let before = checked_file(vault, &grant.file, &grant.logical_path)?;
            let logical_path = format!("{destination}{}", &grant.logical_path[source.len()..]);
            validate_source_path(&logical_path)?;
            members.push(StagedGrant {
                result: ReboundFolderGrant {
                    grant_id: id.clone(),
                    logical_path,
                    revision: crate::random_id()?,
                },
                before,
            });
        }
        if members.len() != revisions.len() {
            return Err(STALE);
        }
        members.sort_by(|first, second| first.result.grant_id.cmp(&second.result.grant_id));
        Ok(members)
    }

    /// Trusted-host prototype. Call with the exact current editing reservation
    /// after every affected session has durably saved. It has no registered IPC.
    pub fn move_vault_folder(
        &mut self,
        vault: &Vault,
        source: &str,
        destination: &str,
        operation: &str,
        expected: &[(&str, &str)],
    ) -> FolderRebindOutcome {
        use FolderRebindOutcome::{Rebound, Refused, Uncertain};
        let (permit, claim) = match folder_claim::admit(vault, source, destination, operation) {
            Ok(admission) => admission,
            Err(FolderMoveOutcome::Refused) => return Refused,
            Err(_) => return Uncertain,
        };
        let Ok(staged) = self.stage_folder_grants(vault, &claim, source, destination, expected)
        else {
            return Refused;
        };
        match folder_claim::place(&permit, vault, &claim) {
            FolderMoveOutcome::Placed => {}
            FolderMoveOutcome::Refused => return Refused,
            FolderMoveOutcome::Uncertain => return Uncertain,
        }
        let rebound = staged
            .iter()
            .map(|member| {
                let file = checked_file(vault, &member.before, &member.result.logical_path)?;
                let before = member.before.snapshot.as_ref().ok_or(STALE)?;
                let after = file.snapshot.as_ref().ok_or(STALE)?;
                before.validate_observed_match(after)?;
                Ok(file)
            })
            .collect::<Result<Vec<_>, Error>>();
        let Ok(files) = rebound else {
            return Uncertain;
        };
        #[cfg(test)]
        super::folder_claim_tests::before_rebind();
        if claim.inspect(vault).ok() != Some((Placement::Absent, Placement::Expected)) {
            return Uncertain;
        }
        for (member, file) in staged.iter().zip(&files) {
            if check_current_binding(vault, file, &member.result.logical_path).is_err() {
                return Uncertain;
            }
        }
        // All fallible reauthorization and comparison finished before any
        // revision, path or watch changed.
        let mut grants = Vec::with_capacity(staged.len());
        for (member, file) in staged.into_iter().zip(files) {
            let member = member.result;
            let grant = self
                .grants
                .get_mut(&member.grant_id)
                .expect("Store exclusively owns the staged bindings");
            grant.file = file;
            grant.logical_path.clone_from(&member.logical_path);
            grant.revision.clone_from(&member.revision);
            grant.observations.clear();
            grant.watch = None;
            grants.push(member);
        }
        Rebound { grants }
    }
}
