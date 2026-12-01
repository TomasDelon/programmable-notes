# Use the reviewed disk version on Linux

1 December 2026. Scoped DATA-01/A05 and EDIT-01/A07 evidence for choosing the
version already on disk after an editing conflict. The editor keeps the
displaced local draft in Recovery and rereads the displayed disk revision
before adopting it. A native save that refused before replacement can use
this path. Transport errors and unconfirmed publication or durability keep
saving paused.

- Debian package SHA256
  `3a98f7413a57700faabd83c907b2188f47b5980fdf9c871615eca4fae9637ce0`.
- Extracted executable SHA256
  `dbeb9130e35f9c9993b5d633515e38e6f7c5a054e7c2c91a65ec86ca71d0b8e1`.

## Real file conflict and restart

The optimized package passed inspection and ran as the normal user with
disposable app data and a private X11 display. An OS picker authorized the
test vault. An independent process observed creation of the editor's save
temporary and wrote different bytes through a file descriptor for the original
note. The editor kept the accepted local edit. **Review changes** displayed both
exact sources, including BOM and CRLF.

**Use disk version** returned focus to the Source editor and showed the
external text. Independent reads before and after the action matched its
bytes, inode, modification time, change time, owner, group and mode. The
next physical edit autosaved normally. After a normal close and fresh OS
authorization, the recovered-copy dialog created a separate file with the
exact displaced draft. Independent reads confirmed both files. The first
two runs preserved the same successful adoption witness. Their restart
observers stopped before verifying a recovered copy. The final observer waited
for restored document focus and used the existing read-only verifier to identify
the exact version in the disposable recovery directory before selecting it in UI.

Controller and application tests also exercise stale local and disk choices,
failed Recovery acknowledgement, cancellation, a correlated pre-publication
refusal, an ambiguous save failure and continued autosave against the
adopted revision. Independent review covered the change's source, filesystem
authority and dismissal. This evidence covers a scoped extracted-image editor
journey. Safe replacement, automatic merge, production runtime containment and
the system-installed update remain separate acceptance work.

## Validation and local delivery

Format, lint, strict TypeScript, 1,586 unit tests, 462 tooling cases, 225
matching Chromium cases, nine Pages cases and four local D1 cases passed.
Native document tests passed with 231 cases and seven existing
infrastructure ignores. Native formatting, library Clippy and optimized
package inspection passed. The source, configuration and test manifest
covered 2,328 files with SHA256
`5ee3bc1177e13f75c692a418fdb9425a0b45005f627431cc34a141fd23087733`.
The applicable input bytes were reread after the checks.

The original local check stopped when hosted tooling filled the machine's
/tmp, after the passing unit and static checks. A smaller validation-only
copy of the pinned Node executable also ran out of /tmp space. The full
tooling suite then passed with the unmodified pinned Node and a disk-backed
/tmp mounted only in its process namespace. The browser and local deployment
checks resumed in the ordinary environment with one worker each.

The tested executable and notices were copied to a digest-specific user-local
directory. The desktop entry was validated and repointed atomically after
the previous file was retained. The existing editor process and its
writing stayed open. The system-installed update path remains pending.

## Copy journal lock follow-up

Native CI run 46631902666 failed at a copy journal reopen with EAGAIN
after the old journal closed. A duplicate-descriptor test reproduced the
failure locally. Explicit unlock on owner drop corrected it. Both read-only
and writable owners retained exclusive access while live and released it
with duplicate descriptors still open. Native tests passed with 232 cases
and the seven existing infrastructure ignores. The last browser input
manifest differed only in the two native copy journal files.

The rebuilt Debian image SHA256 is
`a1254e2db1bb9cb39c7dee8470a26c6ac1274ad8b7a28213265383739b6486a4`.
Its extracted executable SHA256 is
`b68ccd982bd8a6eb4b17550cc748eda330ae5a97bff149089dd106a0d5b768c4`.
Package inspection passed. The same real file conflict journey additionally
created an exact separate local copy before adopting the reviewed disk text.
The original file retained its identity, metadata and bytes through both
choices. Further typing saved normally, and normal close and restart recovered
the exact draft in a separate file. The first observer passed both choices
and reached close. The subsequent observer covered the process exit and
restart. The user-local launcher now points to the rebuilt image.
