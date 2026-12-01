# Authorized vault directory creation

Status: the approved Phase6 creation-only extension is implemented with scoped
installed observations. Existing-entry moves and full Phase6 acceptance remain gated.

Current installed ELF6ee / DEB75bf passed19 editor/folder/context and16
external/full-inventory checkpoints. A separately verified ordinary keyboard
Recovery route passed10 checkpoints; all56 default entries were preserved and
cleanup was unforced/no owned residuals. It does not explain or correct earlier
pointer/AX failures. [Current exact evidence](../security-evidence/2026-11-29-navigation-keyboard/README.md).
The earlier subjects below retain their historical outcomes.

## Phase6 extension — earlier fe6 observations, 29 November 2026

DATA-02/A06 now uses the existing editor-only vault port and shared ProductRoot.
`create_vault_directory` accepts the current vault token, a fresh 32-lowercase-hex
operation correlation ID and the relative path. Closed created/refused/uncertain
replies echo that ID. It confers neither authority nor idempotency. Lost or malformed
replies retain a sticky unknown outcome: no automatic retry or inference from an
observed directory, while ordinary Source editing/autosave continues.

The existing bounded inventory walker emits closed file/directory metadata rows;
directories never acquire Source grants or enter compiler/open-note routes. Empty
folders appear as passive labels in the existing navigation. New document accepts an
existing folder's relative note path. A known creation remains known even if the
subsequent listing fails. Pending dialog dismissal says Close and does not cancel the
operation or suppress later warnings; stale completions cannot dismiss or refocus a
newer dialog.

The authority still targets captured descriptors, including renamed parents. A
display path is not a live ancestry promise. There are no implicit parents,
overwrites, generic filesystem permissions or changed publication guarantees.
Existing-entry rename/move, reference journals and Trash remain outside this packet
because their original-file publication race is unresolved.

Meaningful protocol/UI/filesystem regressions, actual registered 7-editor/7-preview
permission controls, 26 focused matching-browser cases and real Store autosave have
passed. Current installed fe6 / DEB 43ad passed 19 editor/folder/context checkpoints
in 86271 (`lj0fcQ`) and 16 external/inventory/negative/history/restart checkpoints in
98155 (`bOMNdE`). Both preserved all 56 default Recovery entries and ended unforced
without residual processes.

Normal Recovery 6853 (`XhpJPi`) failed at navigation acknowledgement. OS-pointer
33085 (`JP379c`) failed to establish its unique accessibility target before motion or
click; bounded read role 50944 exited 0 without proving successful navigation. No
widening, retry or actual job is pending. The separately proved Root late-choice
guard does not explain those failures.

Full v3 passed 1352 units, 442 tooling controls without skips, 179 matching Chromium
cases, nine Pages and four D1 cases, with 13 separate product-port cases. These bind
the exact 2168-input subject. Public-harness cleanup to normal d610 observation
fidelity is applied/frozen (three RED/23 focused GREEN/static), not a Recovery fix;
final current-source checks passed as recorded below; delivery review, privacy and new-head CI remain separate. Existing-entry
moves/publication/Trash and general native React remain gated. [Current
evidence](../security-evidence/2026-11-29-local-folders/README.md).

Full v4 remains failed: static checks,1352 units and438 tooling controls passed,
then178 browser cases passed and one Restore remained busy. All2179 inputs stayed
unchanged; Pages/storage were not reached. A separate unchanged-assertion two-case
diagnostic passed; the delay remains unattributed. The subsequent final v5 passed
formatting/lint/strict TypeScript,1352 units,438 tooling/zero skips,179 matching
Chromium,9 Pages and4 local D1. Separate product witness13 passed; all2180 captured
inputs stayed unchanged through both. Only result documentation changed afterward
and was formatted separately. No timeout, retry or assertion changed.

## Published backend foundation — historical scope

**Outcome:** DATA-02 gains a real, collision-safe directory operation within an already authorized captured Vault.

**Invariants:** no overwrite, symlink following, recursive parent creation, document grant/revision changes, rollback, automatic retry or display-path authority. Existing source-path behavior stays unchanged.

**Witness:** actual Linux temporary files/directories, no-open payload controls, root-rename and competing-target cases. A metadata-only folder must fail the witness.

**Done:** independently reviewed Rust code and real-file tests, existing native-document regressions and root checks. Empty-folder discovery and installed UI acceptance remain separate.

## Interface and implementation boundary

Add `Vault::create_directory(&self, relative: &str) -> Result<CreatedDirectory, Error>` and export `CreatedDirectory { logical_path: String, durability_warning: bool }`. No Store state, new grant, dependency or generic filesystem interface is needed.

Own `native-documents/src/vault.rs`, the narrow public export/error documentation in `lib.rs`, and `native-documents/tests/vault_directory.rs`. Reuse the retained root descriptor and existing secure parent walker. Factor only common relative-component validation; retain source-extension checks for existing source operations.

Directory paths have at most16 components and4096 UTF-8 bytes. Reject absolute paths, empty/dot/dot-dot components, NUL, backslash and the existing reserved exact directory names. Do not require a source extension. Parents must already be real directories; do not create them implicitly. Preserve the existing ownership/read-only policy and do not rely on privileged test execution bypassing it.

Prepare names and receipt allocations before `mkdirat(parent_fd, leaf, 0700)`. Existing entries of any kind are conflicts; never open them or call existence success. Other failed publication attempts conservatively return existing `PublicationUncertain`. Successful creation plus failed parent sync returns the acknowledged relative path with a durability warning. Never delete the directory to hide a sync error. No post-create pathname open or invented child identity/capability.

Requested private mode remains subject to process umask and filesystem inheritance; do not change global umask or chmod a possibly replaced pathname. Retained parents are captured capabilities, not a live transactional ancestry guarantee.

## TDD and review sequence

- [x] Add failing real-file tests for successful simple/nested creation, exact name/private permissions, collisions including broken symlinks, concurrent creators and existing payloads never opened.
- [x] Cover invalid names/depth/byte limits, reserved names, missing/symlink/FIFO parents, read-only policy and unchanged source-extension validation. Root rename/replaced display spelling must not redirect writes.
- [x] Implement the minimal descriptor-relative operation; test uncertainty and post-publication sync failure through private compile-time test adapters, never production flags/IPC switches. Distinguish injection from actual filesystem success.
- [x] Run Rust formatting and affected native-document tests with the existing pinned toolchain; independent review then root final checks/scans/commit/push.

At this foundation checkpoint, inventory reported source files, so the method did not make empty folders appear in a tree. Do not silently widen its protocol in this packet. A crash or lost reply may leave a created directory without an acknowledgement; future callers must inspect/reconcile rather than automatically retry. Relocation, Trash, references and mutation of unrelated notes are outside scope.

Published in fe590b5. Full native-documents verification passed91 tests with7
pre-existing ignores; the eight directory filesystem cases also passed
independently. Root full-check/scans completed before publication. At that checkpoint, empty-folder inventory, Store/IPC activation and installed
UI evidence remained absent. The later creation packet above has separate evidence.
