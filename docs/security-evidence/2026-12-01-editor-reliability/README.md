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

The user-local application launcher points to this exact verified executable.
Older path-only context records acquire a native directory identity on the
next explicit folder selection. Existing incompatible identities require a
fresh selection. The new receipt remains private and the editor's context
response exposes the display hint only.

A separate Alt+F4 test on the same executable closed with a retained Preview
attempt. The exact attempted bytes were present in Recovery, and the original
file's bytes stayed intact.

[Linux production acceptance](../2026-12-01-linux-acceptance/README.md)
