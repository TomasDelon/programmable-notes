# Source verification after the installed conflict-copy candidate

The four installed Linux journeys belong to commit `0817fd0` and the hashes in
[candidate.json](candidate.json). The following changes run against later source.
A fresh installation is required to extend desktop acceptance to that source.

| Gate          | Later evidence                                                                                                                                                                                                                                                                                                                                                                                  | Remaining acceptance                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| A01, A03, A07 | The previous production package exercised the actual local-vault editor, autosave and byte-exact reopen. Both required CI jobs passed for its source.                                                                                                                                                                                                                                           | Repeat the complete workflow on the final installed product.                                                                                |
| A02, A08      | In matching Chromium, touch selected the writing paragraph, the input-method transport composed Japanese text, and undo restored the full original document including its BOM, CRLF and opaque JSX. The earlier installed editor covered direct correction of invalid math at the document caret.                                                                                               | Physical touch and IME on the installed Linux editor.                                                                                       |
| A04, A05      | A native child exited immediately after exclusive copy publication and before acknowledgement. A fresh process reauthorized the vault, read the exact retained text, inspected the separate destination, and retired the receipt. Scope tests refused a replacement vault or destination parent. The shared UI exercised review before opening a note, unknown outcomes and explicit dismissal. | Installed restart review on the new package, safe original replacement and convergence with a noncooperating writer.                        |
| A06           | Native tests covered pending Save As, hard-link aliases, separate stores in one process, recovery after reauthorization and unrelated saves. The preview showed exact reference occurrences and invalidated stale acknowledgements. When an external observation reported a missing note, the shared editor preserved its original logical path, local text and previous disk observation.      | Coordinated file and folder move publication across processes, per-file reference publication, and Trash/restore.                           |
| A09–A11       | Local available memory was below the fixed 8 GiB guest allocation before host overhead.                                                                                                                                                                                                                                                                                                         | Inline runtime integration and installed containment, teardown and editor-continuity evidence.                                              |
| A12           | The previous installed package exercised Mathematics preferences, editing, undo and restart.                                                                                                                                                                                                                                                                                                    | Interactive native React behavior.                                                                                                          |
| A13           | A real control-only Debian archive and a private synthetic D-Bus service exercised interrupted-update reconciliation. Conflicting package state or missing bounded history retained the staged attempt. The updater suite also exercised abrupt process exit and a duplicated lock descriptor.                                                                                                  | Verified immutable package handoff, owner-approved feed and signing custody, and an installed upgrade. Production installation is disabled. |

The first combined updater run intermittently returned unconfirmed before reading
history or querying package state. A duplicated-descriptor regression established
that implicit closure could keep a directory lock held after its owner finished.
Explicit owner unlock passed five concurrent suite runs. The exact failing
interleaving was not traced. An early copy backend test also caught an attempt
to acknowledge through a read-only journal handle. The corrected route takes
a mutation-capable handle only for explicit acknowledgements.

The relevant native controls operate on disposable files. Injected failures,
process exit and synthetic package state do not establish power-loss behavior
or an actual system upgrade.

The subsequent production Debian artifact passed package inspection at 12,899,410 bytes.
Package SHA-256 is `09816e2e33cbab617a911a1aad1c5cfe2399b42e936476f5824e0c8dcb8da056`.
Its executable SHA-256 is `882e360c0151d63c514f3e1889b26d7c70ceef481cd30104208ea98fe01fdc75`.
Noninteractive desktop installation authority was unavailable. The machine's
installed executable retained the earlier identity recorded in candidate.json.

The final local check passed 1,480 unit tests, 451 tooling controls, 185 matching
Chromium cases, nine Pages cases and four local D1 cases. All 14 separate
product-browser cases passed. The native document suite passed 206 tests with
seven existing environment-dependent cases ignored locally; the backend passed
52 and the updater passed 38. Native document library/changed-target and updater
all-target strict Clippy checks passed.

Native CI on `5923741` stopped while compiling a legacy-record test. That fixture
formatted a digest with a trait unavailable in the runner's build. The corrected
fixture encodes each digest byte as two lowercase hex digits, preserving the
same historical checksum and all assertions. Production code and the package
identities recorded above are unchanged.
