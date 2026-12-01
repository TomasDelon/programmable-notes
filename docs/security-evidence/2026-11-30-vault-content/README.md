# Read-only vault search and backlinks

Scope: PRODUCT-01, DATA-02 and EDIT-01. This packet restores useful native sidebar
behavior without granting document code any authority or opening all notes as
writable sessions. It does not complete the Linux product or enable native React.

The editor-only `read_vault_sources` command accepts the current OS-authorized
vault identity and up to eight validated source paths. It returns an ordered
consumed prefix with at most 1 MiB of UTF-8 source, 500,000 bytes per file.
Descriptor-rooted no-follow reads revalidate the named file and parent. It holds
neither the editing Store nor current-vault mutex across file reads. Missing,
unreadable, changed or invalid source is an unavailable row. No writing grants,
watchers or auxiliary index files are created.

The shared application verifies batch source digests, overlays accepted canonical
sessions, and retains compact result projections. A scan tranche is bounded by
256 files or 8 MiB; continuation is explicit. Inventory catalog changes and live
source revisions retire old positive and negative results. Identical metadata
polls preserve coverage. Direct live lookups inspect at most the editing-session
budget instead of cloning the full inventory for each scanned file.

Search preserves full-path matches, including unreadable notes. Connections use
the existing link parser/resolver and report incoming occurrences, including
aliases. Limited parsing, unreadable sources and result limits remain visible.
Completed scans describe a sequence of reads, not a simultaneous or continuously
fresh filesystem snapshot. Refresh rereads unopened sources. Result opening requires current navigation intent. After opening the current
file, only verified accepted source authorizes a caret jump; a same-size rewrite
cannot authorize an old span. An acquired note from a retired
request remains retained without replacing the selected note.

Focused source checks passed 119 application/UI cases, 218 native-document tests
with seven unchanged declared ignores, strict library/content-test Clippy and
55 Tauri tests. Preserved REDs cover missing APIs, incomplete parser traversal,
inconsistent source/hash, late selection, metadata-only path results and a real
CodeMirror backlink jump missing its required source witness. The corrected
backlink test verifies the exact source offset rather than only opening a note.

A separate test-feature empty-shell image, SHA256
`7317d50ffa07e57f29d6057523b38772f30699ff9cbd1275b016c87e7a936c3d`, passed eight
correct-shaped editor scope refusals and eight preview ACL denials. It executes
no authored component or supervised preview. Those controls are not production
namespace/seccomp, network/resource or general native React acceptance.

Final repository checks passed formatting, lint, strict TypeScript, 1,529 units
in123 files, 455 tooling controls with zero skips, 190 matching Chromium cases,
nine local Pages and four local D1 cases. The separate product-browser witness
passes14 injected-port cases; those are not native OS/filesystem evidence.
The initial global TMPDIR setting caused six tooling refusals (Unix socket path
length and a CommonJS fixture under an ESM package). The affected ten controls and
the full command passed with the normal temporary-directory setting. No source,
assertion or isolation setting changed to obtain that result.

The inspected production package is SHA256
`2b2e6f11ac7fb3fa0f6631a66c49ebcd9a61363ad7d0bd89a01befb3b213916f`,
extracted executable `4f3f4e1a9391cfa8cda9841e3d319c704ae492b2f5780edcbc5331de1648fd73`.
The actual normal-user WebKitGTK journey selected a300-file disposable vault
through the OS picker, continued bounded scans, found unopened body text and an
aliased backlink, and opened it at the exact source position. Real keyboard input
at that position and undo independently matched BOM/CRLF disk bytes. A same-size
external rewrite of another unopened referrer refused the stale span. Path search,
mode0640 preservation and normal Alt+F4 process exit passed. Two failed observers
remain retained: an offscreen inventory row and a premature click during the
editor-focus/sidebar transition. The corrected probe uses ordinary path search
and actual settled visibility/focus, without changing application behavior.
See [native receipt](native-content.json), [registered-command scope](registered-command-controls.json)
and [source-bound results](results.json).

These are extracted-image observations; the system-installed owner window is
still older. The owner subsequently authorized preserving its draft and normal
closure without further questions. The obsolete installation wait was stopped
before any installer child existed. New dollar-escape/demotion semantics requested
by the owner remain the next implementation task; earlier math checks do not
establish that new behavior. No discarded writing or installed upgrade is claimed.
