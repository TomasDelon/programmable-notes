# Linux editor reliability implementation plan

**Goal** — Make Linux daily editing and navigation reliable, then meet the approved Linux acceptance criteria.

**Architecture** — Keep the shared source and history authority, the existing native vault capability boundary and the shared sidebar presentation. Exercise each path using a disposable Linux vault.

**Specification** — [Product contract](../../PRODUCT_CONTRACT.md), [acceptance criteria](../../PRODUCT_ACCEPTANCE.md), and the approved Linux finish plan. The owner now expects an explicitly chosen vault to reopen on a later launch.

## 1. Fix editing of saved text

- [x] Reproduce Backspace, Delete and selection deletion in Preview of a saved note after reopen. Cover single-character paragraphs, soft and hard line breaks, joins, and source spelling at the caret. Capture the reason for any refusal using synthetic text.
- [x] Correct the smallest shared editor transaction or source-mapping fault in `src/editor/rendered`. Keep the prior whitespace and normal-close fixes and keep opaque source and genuinely ambiguous edits protected.
- [x] Verify ordinary continued typing, exact disk bytes, Undo and Redo, and closing with and without a retained attempt.
- [x] Cover selecting and deleting the entire first or middle soft line. Preserve the exposed line breaks and verify continued typing in a reopened vault.

## 2. Reopen the last authorized vault

- [x] Add failing restart and replacement-path tests for the existing native vault and desktop context boundaries. Cover renamed, replaced and inaccessible directories, older path-only records and a manual choice racing startup.
- [x] Persist an identity-bound receipt after a real folder selection. On startup, validate the receipt inside the native boundary and issue a new opaque grant for the same folder. Reuse normal vault inventory and note restoration. Keep last-note state scoped to the validated vault.
- [x] Verify an actual normal close and relaunch with no picker for the same folder, then repeat with a synthetic replacement at the former path and check that the replacement stays unopened.

## 3. Match the web sidebar

- [x] Compare the actual web and Linux sidebar interaction and CSS. Cover search, recents, collapsible Documents, Connections, creation, and expanding folder rows.
- [x] Reuse the web sidebar layout and meaningful shared controls in ProductRoot. Keep native vault and recovery actions accessible in the appropriate state. Expose file actions only where native behavior has been verified.
- [x] Verify the packaged tabs, current-session recents and collapsible Documents on Linux.
- [x] Store recent paths in a separate private, bounded shelf keyed by the validated native vault identity. Match the web's stable order, removal and Show more behavior. Replaying a last-note selection at startup leaves the shelf unchanged. Serialize ordered add and remove mutations against the current shelf so quick edits or a second window preserve both operations.
- [x] Use the native chooser and exclusive-create authority for file import. Verify cancellation, mixed selections, duplicate basenames and partial results. Reuse shared sidebar file actions as the underlying operations pass acceptance.
- [x] Verify the sidebar search and file navigation journey with Tab and Enter against the web reference. Confirm Ctrl+backslash and literal AltGr entry separately on the French keyboard layout.
- [x] Match the web's source-folder import. Select a directory through the native picker, preserve its top-level name and nested source paths, refuse occupied names, then verify open and restart in the packaged Linux editor.
- [ ] Match the web's note attachments. Add a validated image or PDF through the native picker, retain its exact bytes in the authorized vault, and verify Preview, export, cancellation and restart without risking unrelated note text.

## 4. Complete Linux acceptance

- [ ] Verify the integrated Linux build on one release candidate. Keep user documents and active Recovery data outside test fixtures.
- [ ] Close the remaining production gates for concurrent edits, folder and Trash lifecycle, reference updates and React isolation. Track signed distribution separately as required by the approved plan.
- [ ] Run required checks, independent review and the secret scan before updating the existing draft PR. Verify both required jobs on the exact revision.
