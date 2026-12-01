# Linux editor reliability

The user-local release candidate was built as an optimized Debian package.
Package SHA-256 `0351fa6a1e8e5b5f4ab85ea5b5d5318b243f068637fe48ed44cbf5777c5f175b`.
Executable SHA-256 `c3baa3f7d0dc1cc842e6981e8bbea2a76189348299891b50f1633e193ceb66d0`.

## Verified Linux journey

A disposable profile chose a real vault, opened a note, and closed normally.
Relaunch from that same profile restored the vault and the selected note without
a picker. The next restart rejected a different directory at the original path.
The rejected directory's note retained its exact bytes.

Preview used a previously saved, reopened note with a soft line containing one
character. Backspace left the line editable. Another trusted key autosaved on
that line. Undo and Redo matched the exact prior file bytes, including BOM and
CRLF. No recovery notification appeared during the successful deletion.
Deleting all of the first or middle soft line in other saved notes likewise
left an editable line that accepted another key and autosaved exact bytes.

The sidebar uses the existing web CSS for tabs, search, recents and the
Documents section. The Linux journey observed the restored note in Recents,
collapsed and reopened Documents, and switched to Connections and back.
Typing a query found content in an unopened note and opened that file from
the results. Its bytes matched the original.
Recents records visits during the current session. Native creation, recovery
and vault selection are present. Full web feature parity, including persistent
recent history and native import, remains a separate requirement.
The focused Chromium pending-copy journey also passed after giving the
copy and move recovery panels distinct React keys.

The user-local application launcher previously pointed to this executable.
Older path-only context records acquire a native directory identity on the
next explicit folder selection. Existing incompatible identities require a
fresh selection. The new receipt remains private and the editor's context
response exposes the display hint only.

A separate Alt+F4 test on the same executable closed with a retained Preview
attempt. The exact attempted bytes were present in Recovery, and the original
file's bytes stayed intact.

## Persistent Recents candidate

Package SHA-256 `7ffd9d003fa3d3770905de53f747bf2fd6ce7054515b5ff2eccff5a629565024`.
Executable SHA-256 `50f6cfa176b121b73bd9e6a31424dc9eefcd9663bf0bdfe111f4c535c08241b0`.

In packaged WebKitGTK, four explicitly visited notes appeared in visit order.
Removing the selected note's shortcut left the note open. After normal close
and relaunch, the note reopened with its shortcut still absent. Another visit
preserved the existing order, and explicitly opening the removed note appended
its shortcut. The same journey repeated exact Preview deletion, continued
saving, Undo and Redo, sidebar body search and refusal of a replacement vault. A separate normal close on this executable with
a retained Preview edit again preserved the attempted bytes in Recovery and
left the original file unchanged. The user-local launcher was validated
against this executable.

The shelf keeps up to 30 paths each for the 16 most recently modified vault
shelves. The private application record uses authorized directory identities.
The editor receives the relative paths for the selected vault. Linux library tests covered repeated visits, removal, replacement
vaults, two concurrent writers, malformed state, and a confirmed rename.
The UI shows the first seven shortcuts and expands to Show more. Focused
coordinator tests held shortcut writes across window close and vault
switching, and confirmed a note move after a lost acknowledgement. A stalled
shortcut transport has a bounded wait so preference I/O cannot indefinitely
hold the editor open. Changes still queued at the deadline may remain local
to that session.

The display and browser scratch tests ran without changing host mount
configuration or sandbox permissions. The desktop witness used the real
local host with private profiles. Earlier unsuccessful harness runs hit a
full temporary filesystem, nested namespace refusal or a hidden hover
control. Their results were retained. A prior full check exposed a close
admission timing regression on a vault with no pending shortcuts. The exact
candidate keeps the original synchronous admission for that case.

## Linux source-file import

Package SHA-256 `d70571f9544390dd240b7e5821b984ca18e8b25259e0168c2cd09f3798c7a462`.
Executable SHA-256 `26277551914bd39d4670793244e8ff0be3e822dd05babb51780e227597f4cedc`.

The Documents toolbar opened the native multi-file chooser. Cancel preserved
the selected note and vault contents. Selecting a related MDX note and TSX
module preserved exact BOM, CRLF and original file modes, and opened the
copied note. Importing an occupied name preserved the existing note and the
current selection. Normal restart reopened the imported note and both copied
files still matched the chosen sources. This executable was installed through
the user-local launcher. It passed the vault, Recents, soft-line editing,
and exact retained-Preview close witnesses above.

Native import validates bounded source files before publication through
pinned regular-file descriptors. The active vault grant is rechecked before
publication, each file is exclusively created, and an uncertain publication
stops the remaining batch. Tests covered invalid UTF-8, duplicate names,
symlinks, FIFOs, size limits, an occupied name and a terminal uncertain
publication. The editor keeps focus and selection with existing writing after
a delayed import open. The Documents toolbar exposes refresh after an
unconfirmed outcome, including after its notice is dismissed.

The native runtime witness used a disposable vault, two original fixture files and GTK
accessibility at the actual OS chooser. Early harness attempts exposed GTK
directory confirmation and test fixture mode mistakes. Their receipts were
retained.

## Linux sidebar keyboard journey

The import executable also passed Tab and Enter navigation from Documents
into the focused Source editor. Keyboard search found content in an unopened
note and transferred focus into that note. Keys switched between Documents
and Connections, collapsed and reopened Documents and a nested folder, and
opened the nested note. Removing its Recent shortcut by keyboard left the
note selected. The synthetic driver key left Ctrl+backslash unverified. A follow-up used
trusted X11 keycodes on the French layout. AltGr alone entered and saved
the literal backslash. Ctrl with AltGr and the backslash key opened
navigation while preserving the document bytes.

## Linux source-folder import

Package SHA-256 `9ba7ad39c166026eeb1d2a120d8f43ee24ea60030da4f571464192f4c233a82c`.
Executable SHA-256 `329cb26bbb286775152a2d1b69e56e38d74ad1cb75540fb3c6eda829b82fea0e`.

A Chromium reference journey imported a source folder and confirmed the selected
Markdown note, nested TypeScript path and exact source bytes. The Linux
Documents toolbar opened the GTK folder picker. Cancellation and a selection
containing an unsupported file left the vault and current note unchanged.
Importing an MDX note and its nested TSX module preserved the chosen top-level
name, relative paths, and exact BOM and CRLF bytes. The app opened the copied
note. Importing the same folder through the command palette left both files
and the selected note intact. Normal restart reopened the imported note.

The native command prepares a bounded tree of source files in private
vault storage and publishes the folder with one no-overwrite rename. It verifies
the expected paths, inode identities, bytes and regular-file link counts
before and after publication. A substituted file after rename or a failed sync
leaves the result unconfirmed and requires inventory inspection before retry.
Interrupted staging entries stay private and are bounded. Tests covered a late
occupant, a substituted stage, same-byte hard links, postpublication replacement,
invalid UTF-8, excessive depth, and malformed native
replies. Empty folders and binary attachments remain outside source-folder import.
A first harness run confirmed cancellation, refusal and publication, then timed
out trying to hit the toolbar immediately after opening the imported note.
The passing run exercised the command palette for that step.

## Focus and current Linux package

The full suite exposed a sidebar reopening race after rapidly opening notes.
An opening closed navigation both on selection and again when the next editor
received focus. A deterministic test observed two closes. The focus transfer now
uses the original open request and closes the sidebar once. A second test
confirmed that guarded auto-open after import also focuses the editor.

The user-local launcher points to executable SHA-256
`2d4dfef1d5431e5bebbfce6ae4a85304f6c814b69122452bf692f72082c9c44d`.
The matching Debian package SHA-256 is
`0dc340f4d418fff538c7f61fe98088238838f9fb13f29c447eb08fac66a31d67`.
The rebuilt Linux app passed folder import with automatic editor focus, ordinary
file import, vault and selected-note reopening, refusal of a replacement vault,
Preview deletion with continued autosave and exact undo/redo, retained-draft
close, persistent Recents and French keyboard navigation.

Attachments remain open. The web inspector exposed **Add image or PDF** and
passed its asset tests. The same note details panel in this installed Linux
image exposed move or rename, export and close. A disposable Linux session
confirmed that the attachment action was absent and then closed normally with
the fixture's original bytes intact.

[Linux production acceptance](../2026-12-01-linux-acceptance/README.md)
