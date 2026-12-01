# Linux source export

The document details panel and command palette expose **Export source**. The Linux editor captures the currently accepted source and original filename before opening the native folder picker. It creates a new file under the selected folder and refuses an occupied name. Cancellation leaves the note and destination alone. If the editor cannot confirm a write, it asks the user to check the destination before trying again.

## Exact Linux package

- Debian package SHA-256 `db5234196d5cfe7a3b2b3dc50b4b815f6f22599d730dcdf17901c715fa1b7534`.
- Executable SHA-256 `0ea123156921887293d4244c72f174ff79e38c8f060d39f861ab53b5c37b428d`.
- Scope was an extracted Debian package on local Linux/WebKitGTK, using a private X11 display, synthetic vault and normal editor window.

The journey typed into the actual Source editor, opened the owned folder picker and cancelled, selected a folder containing a file with the same name, then selected an unused folder. Cancellation created no file. Collision preserved the occupant's inode and bytes. Successful export matched the accepted source byte for byte, including its BOM and CRLF, and left the original source's inode, mode and timestamps intact. After export, keyboard Undo and Redo changed the original through ordinary autosave. The exported copy retained its bytes throughout. The test closed its own window normally.

Earlier candidate dialogs opened but could leave the folder confirmation button disabled on the next visit. The final candidate uses the same Home-initialized picker as vault authorization. All three invocations passed on the final package.

The same package passed the separate writing and Settings journeys. Invalid
`$\forr$` appeared in red with no error notification, incomplete `$$x$` saved as
escaped literal text, and Undo and Redo matched the exact prior bytes. Ordinary
writing after the formula, sidebar selection, and cancellation of a move also
passed. The signed update channel reported its unconfigured state and the editor
still autosaved the next keyboard edit.

The separate conflict journey on the same executable created an exact local
copy, adopted the reviewed disk version without changing its inode or timestamps,
and recovered the exact draft after restarting. These journeys used disposable
vaults and closed normally.

## Automated scope

Focused tests cover stale selection, duplicate dispatch, exact source handoff, ambiguous acknowledgement, an occupied name and a dangling symlink. Native negative controls cover reserved destinations and invalid filenames. Registration checks cover the editor-only command and the native folder chooser. The full Linux acceptance matrix is tracked separately. [Linux acceptance status](../2026-12-01-linux-acceptance/README.md)

`npm run check` passed against 2,330 frozen inputs. The run covered formatting,
lint, strict TypeScript, 1,589 unit cases, 463 tooling cases, 225 matching Chromium
cases, nine Pages cases and four local D1 cases. The native document suite passed
with seven existing infrastructure ignores. Native formatting, strict library
Clippy and package inspection passed. The first full run caught an omitted
entry in the exact editor-only permission test list. Updating that assertion
left the exercised package bytes unchanged.

## User-local delivery

The desktop entry was switched atomically to the exact tested executable after
the required local checks passed. The prior desktop entry and verified Debian
package were kept in private local evidence. This installation uses the current
account's application directory. The system-installed package and signed update
channel have separate acceptance requirements.
