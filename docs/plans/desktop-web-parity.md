# Web and Linux desktop parity

The owner reported working web functions missing in the installed Linux app.
The original system-installed executable inspected at the start had SHA-256
`882e360c0151d63c514f3e1889b26d7c70ceef481cd30104208ea98fe01fdc75`.
The application code is from the source checkpoint preceding `5078200`, whose
subsequent change only corrects a test checksum fixture.

## Writing failure reproduced from the installed app

The owner reported that ordinary mathematical writing produced error
notifications and that incomplete syntax should stay editable. The running
installed app exposed a retained-edit notice whose detail was “This edit cannot
be represented faithfully in Markdown.” Its retained draft differed from the
accepted `.md` source by a space after the closing dollar of the final `$x$`.
Private diagnostic text remains ignored and outside the public fixtures.

A synthetic equivalent reproduced the failure both in the shared editor's
ProseMirror transaction and in Chromium running the native product with injected
filesystem ports. Adding the space from inside the mathematical node preserved
an end-of-line whitespace character that Markdown discarded when reparsed.
The correction uses the existing math-boundary reparse and represents that new
space as prose, keeping the previous source suffix and its hard breaks intact.

Focused verification passes 193 tests across the rendered editor, source bridge,
product root and vault tree. Actual browser keyboard controls pass continued
writing, exact BOM/CRLF and neighboring opaque JSX, autosave and canonical
undo/redo in both `.md` and `.mdx`. Browser keyboard tests also cover the owner's
`$\forr$` and `$$x$` examples. A direct local WebKitGTK run of the executable extracted from the production
package passed the reported caret sequence, invalid-command coloring, incomplete
dollars and exact-file undo/redo. The system installation still holds the prior
executable. Earlier installed attempts against the prior executable used
an incorrect literal-space expectation for newly serialized prose. Those failed
observations remain retained.

## Navigation corrections in the same source candidate

The product now supplies parsed wikilinks from the selected canonical source and
resolves them against note metadata from the vault inventory. Opening a target
uses the existing current-session and document-focus checks. Missing, stale or
ambiguous targets preserve the current note. Folder navigation now uses a
collapsible hierarchy with full-path accessibility labels, state for
collapsed folders and scope reset on a new vault authorization. Search reveals
ancestors of matching paths and restores disclosure state when cleared.

## Latest scoped progress

The [current math packet](../security-evidence/2026-11-30-dollar-demotion/README.md)
closes Preview dollar ownership, demotion/repair, escaped inner TeX dollars and
plain clipboard promotion/Undo gaps. A strict recovery acknowledgement correction
removes the actual operational error seen during native repair. Fresh native
journeys and ordinary owner Wayland input pass on the new user-local installation;
the normal desktop entry now resolves to that verified executable. The system DEB
and signed distribution remain separate, and general native React remains gated.

The new [single-file move packet](../security-evidence/2026-11-30-file-moves/README.md)
adds source-derived document details and actual rename/move with explicit
uncertainty/recovery. The production extracted image passes the owner's math
examples, exact history, real movement, occupied refusal, continued autosave and
normal close/restart. A real screen review exposed the details-title overlap;
a failing character hit-test and actual WebKitGTK geometry/visual checks verified
the correction. That packet tested an extracted image; the newer user-local upgrade is recorded
above. These scoped checks do not establish whole-product acceptance.

## Findings from the current entry points

`src/main.tsx` opens `WebApp` in a browser and `NativeProductEntry` on Linux.
Both reuse `DocumentSurface`, `SourceEditor`, formatting, math and interaction
helpers. The surrounding workspace controls and platform wiring differ.
Consequently shared document editing alone does not provide equivalent product
behavior. The owner requires a coherent desktop product under PRODUCT-01,
EDIT-01, DATA-01, DATA-02, REACT-01 and PLUGIN-01.

| Behavior                                  | Web implementation                                                             | Current Linux implementation                                                                        | Next correction                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Wikilink navigation                       | WebApp supplies parsed links and openDocument to SourceEditor.                 | Current canonical links resolve through the guarded document-open interaction.                      | Resolve the selected canonical source against the vault catalog and use the existing guarded document-open interaction.       |
| Folder navigation                         | WebApp renders expandable tree nodes.                                          | The real vault inventory projects a collapsible, case-preserving folder tree.                       | Reuse the folder projection and navigation row behavior with actual vault entries.                                            |
| Recent documents                          | WebApp exposes recent documents through its navigation.                        | ProductRoot has no recent list.                                                                     | Track actual document selection, with bounded preference storage and paths treated as hints.                                  |
| Search                                    | WebApp searches document content and ranks title matches.                      | Bounded read-only source scans cover body text while preserving full-path matches.                  | Actual extracted-image body search passed; retain explicit read-time coverage.                                                |
| Connections and backlinks                 | NoteConnections uses a workspace link index.                                   | The sidebar shows canonical outgoing links and verified incoming occurrences with coverage.         | Actual unopened alias navigation, caret/undo and stale-source refusal pass in WebKitGTK.                                      |
| Details panel                             | WebApp shows document details and actions.                                     | Source-derived path, words, real storage status and supported close/move actions are present.       | Reuse source-derived details and expose supported actions with their actual status.                                           |
| Command palette                           | WebApp includes import, export, backup, theme, lifecycle and recovery actions. | ProductRoot exposes formatting, choose/create/open/close, modes and settings.                       | Restore existing available actions first and connect platform operations as their services become ready.                      |
| Images and PDFs                           | Browser assets support file input, paste/drop and a gallery.                   | Native source inventory and editor props supply no binary assets.                                   | Add a scoped attachment service and reuse the presentation.                                                                   |
| React, local imports and runtime controls | Web document renderer receives grouped files and assets.                       | ProductRoot disables execution and supplies the selected file alone.                                | Integrate the native isolated renderer and authorized import snapshots, then verify direct local interaction and containment. |
| Rename, move, Trash and restore           | Browser workspace lifecycle updates its persisted workspace representation.    | Single-file real move is implemented; directory moves, linked rewrites and Trash remain incomplete. | Finish real-file operations and their interruption recovery before exposing the shared controls.                              |
| Export and backup                         | WebApp delegates to browser download and workspace backup.                     | ProductApplication has no corresponding native services.                                            | Define explicit local export destinations and a bounded vault backup workflow.                                                |

These are source-confirmed missing paths and platform dependencies. Individual
editing failures in WebKitGTK require reproduction in the installed app. A
browser transport fixture cannot establish an installed engine failure or pass.

## Execution order

1. Restore note navigation using shared link syntax and existing scope guards.
2. Restore tree navigation, useful document details and available command actions.
3. Add recent documents and bounded search, preserving source and pending input.
4. Complete real file lifecycle and connect shared lifecycle controls.
5. Connect attachments, local imports, inline React and explicit export services.
6. Compare actual desktop interactions with the corresponding web behavior on
   one installed candidate, recording missing, refused and failed actions.

Tests use disposable files and controlled components directly on local Linux.
The owner deferred mobile and touch work and directed that no VM be created.
Signed updates retain their separate distribution acceptance gate.
