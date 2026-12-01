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

## Focus and source-folder package

The full suite exposed a sidebar reopening race after rapidly opening notes.
An opening closed navigation both on selection and again when the next editor
received focus. A deterministic test observed two closes. The focus transfer now
uses the original open request and closes the sidebar once. A second test
confirmed that guarded auto-open after import also focuses the editor.

The source-folder package installed for local use had executable SHA-256
`2d4dfef1d5431e5bebbfce6ae4a85304f6c814b69122452bf692f72082c9c44d`.
The matching Debian package SHA-256 is
`0dc340f4d418fff538c7f61fe98088238838f9fb13f29c447eb08fac66a31d67`.
The rebuilt Linux app passed folder import with automatic editor focus, ordinary
file import, vault and selected-note reopening, refusal of a replacement vault,
Preview deletion with continued autosave and exact undo/redo, retained-draft
close, persistent Recents and French keyboard navigation.

## Linux image and PDF attachments

Package SHA-256 `6e18913d7f0dcd82f137ce20e506f16d1011c3404dd5e849b4db4f28402c1347`.
Executable SHA-256 `e0553a414cb60bc65c1f5fffdc80ac2cffcf4ddba43393a50049d5d62cb16ad0`.
This executable was installed through the user-local launcher.

The previous package's Note details had no attachment action. In the new
package, **Add image or PDF** opened the GTK picker. Cancel and a malformed
PDF kept the note unchanged and created no attachment store. A PNG and PDF
produced the exact original bytes in the authorized vault and one undoable
source change per picker selection. Both changes preserved the note's BOM
and CRLF. Undo and Redo changed the actual note file. Preview and the details
panel decoded the PNG, and Download copied the exact PDF through the native
folder picker. The same note and both attachments returned after restart.
Adding the original of an unavailable attachment with the same digest and
label refreshed the gallery immediately.

An independent writer changed a different fixture while an editor save was
in flight. The attachment action stayed disabled while saving was paused.
Choosing the reviewed disk version preserved its exact bytes and filesystem
identity and enabled the attachment action again. A focused test raised the
same conflict while the picker was open and observed cancellation before any
asset reads or publication.

The desktop grants these commands only to the editor. The picker opens pinned
regular files. The editor checks each media container, its content digest and
image decoding before requesting publication. The vault scope binds the
selection to a loaded note, and the editor checks that its source remains
current before inserting references. The vault store verifies scope, size,
ownership and exact digest, creates files without replacing occupied names,
and rechecks the published bytes. The viewer receives only validated assets
referenced by the current note. PDF export uses a separately selected folder.
Existing standalone source export carries the Markdown references. Complete
attachment recovery also needs the vault's stored media files.

Native tests covered exact bytes, deduplication, wrong digest at an occupied
name, private directory symlinks, size limits, cross-vault and retired grants,
and destination collisions. Unit tests covered the binary IPC and byte-array
fallback, invalid content, stale editor source and an unclosed Markdown fence.
The first packaged run demonstrated import, gallery and history, then timed
out at an ambiguous Preview image selector. The repeated observation located
the image inside the rendered editor. The final package also passed the
real-vault reopen, Recents, saved Preview deletion and retained-draft close
journeys.

The same package passed native caret input for incomplete dollar delimiters,
red invalid TeX, exact Undo and Redo, and ordinary typing after a formula.
The first attempt could see the formula but its click was intercepted. The
passing run waited for the Source-to-Preview focus transfer and a successful
hit test in the actual rendered paragraph. The user-local launcher started
and closed the exact executable with automation disabled.

## Linux saved paragraphs and literal spaces

Package SHA-256 `f02411712fe0b0979ffb2da932e6af9e4097d0ba0260ff0fb6b0d777d032ee89`.
Executable SHA-256 `19d1885972788601e9045a3fe0b9754cdc3fc5f9e942b5912fbcfe2300f788fb`.

The previous executable performed ordinary deletions around a saved `&#10;`
reference. A second fixture included a literal space before an earlier
physical CRLF and reproduced the recovery warning. The source mapping had
lost track of the invisible whitespace, attempted to rewrite the paragraph,
and could not reparse the final exposed break faithfully.

The updated source mapping recognizes the same trimmed soft breaks as the
Markdown parser and preserves untouched source bytes. The exact Linux package
deleted the saved character in the failing fixture, saved the file, and
accepted exact Undo, Redo and further typing. Separate native cases covered
forward Delete, Backspace, selection deletion, line joining, and complete
paragraph deletion. Typing a long line in Preview stored literal spaces
between words and at the paragraph end. Switching to Source showed those same
spaces. Already stored interior entities and unrelated lines retain their bytes.
The native witnesses used disposable vaults and did not edit personal notes.

## Compact Preview insertion caret

The shared web and Linux editor draws a font-relative insertion caret at the
browser's collapsed selection. The browser continues to own that selection
and text input. Composition and forced colors use the browser caret.

The Linux baseline above painted 21 pixels in prose and immediately after an
inline opening dollar, and 30 beside the rendered inline fraction and inside
display math. The new package painted a single 14-pixel by 1-pixel caret at
all four positions. The measurements compare the visible and hidden phases of
the blink on the private X11 display with native WebKitGTK. Keyboard selection
remained available and typed text saved to the file. The Chromium test checked
the size and location against the browser selection and verified typing,
range selection and focus loss.

Package SHA-256 `8401ad89ce9ec2ffd7439b97955c365ce838518afa07a4e1927006dae77054e1`.
Executable SHA-256 `9846c360be2890a6341f9b1cfb7eeae4d4438a841fc2f2d2741a05a7e16bce73`.
The user-local desktop entry started and closed that executable with automation
disabled and a disposable profile. The same package repeated the seven
saved-paragraph deletion cases, literal spaces on disk and in Source, and
the exact saved-text Undo, Redo and further typing journey.

[Linux production acceptance](../2026-12-01-linux-acceptance/README.md)
