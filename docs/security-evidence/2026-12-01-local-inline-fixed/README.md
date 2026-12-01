# Fixed same-window Linux React proof

1 December 2026. Scoped evidence for REACT-01 and SECURITY-01, approved finish
plan task 8. This is a fixed diagnostic, not A09/A11 or production runtime acceptance.
The existing installed editor and owner note were not used for these tests.
No sudo, VM, system policy change or general native React enablement occurred.

## Observed behavior

The production baseline displayed the real Before/After paragraphs but had no
native fixture Plug below the editor's X window. A diagnostic build then embedded
one 300×120 supervised Plug between those paragraphs in the same Tauri window.
Independent X tree/sentinel inspection rejects a standalone preview or a plain
editor DOM counter. Physical input incremented the compiled React counter and
typed into its field. The source file remained unchanged by child input.

The final combined run preserved counter/field state through real prose autosave and
Undo, physical scrolling out of view and back, and clipping during window resize.
The native widget became unviewable while clipped and returned with state intact.
Switching documents stopped the owned service; its cgroup was empty or absent,
and an unrelated note continued autosaving. It also exercised Shift+Tab,
Space and Tab within the child, Unicode clipboard paste, and Tab back to the real
editor webview. The final combined run used the editor/helper images below.

| Image              | SHA-256                                                            |
| ------------------ | ------------------------------------------------------------------ |
| Diagnostic editor  | `0b481022cfbdf027341fdded043bb559ded92167427ccab3b27a4a2d81d432c0` |
| Fixed local helper | `a2566b3455990e7514dbe1fbac2f0e573caa75f84561993f874a585bd82ab3dd` |

The actual observed service had memory.max 536870912, memory.swap.max 0,
cpu.max `25000 100000`, pids.max 128, NoNewPrivs 1 and a network namespace distinct
from the editor. The unchanged supervisor checks these effective restrictions
before sending the native-captured socket ID. The child waits for that input
before GTK/WebKit construction; native browser guards still precede publication.
The helper separately checks its own cgroup controllers, nonroot identity and
NoNewPrivileges. These checks do not authenticate hostile same-UID unit creators.

## Failures retained

The first candidate did not produce an embedded Plug. An added helper check could
not read the editor's `/proc` network namespace across the user-namespace boundary.
Two empty-input controls refused before GTK; a separate trusted OS observer
confirmed the namespace-read EACCES while recording distinct effective namespaces.
Independent review accepted the narrower editor-supervised launch claim: the
existing supervisor verifies network separation before releasing stdin; the child
does not independently duplicate that inaccessible comparison. Ordinary standalone
helper invocation still refuses its cgroup, and supervised empty input refuses
its invalid socket ID before GTK. No isolation setting was relaxed.

A keyboard run could not start its clipboard step because xclip was unavailable.
The replacement test used an owned GTK clipboard provider on the private X server;
the failed run is retained separately. Cleanup observations distinguish an inactive
unit awaiting collection from a live service, and wait for Stop acknowledgement.

## Default package and recovery checks

The normal DEB was rebuilt and inspected (SHA-256
`da81283c52b88e96ad5fa6feb6afd4a8fa9ce27642c16862167e2523e7febc8e`;
extracted ELF `388d1187b82646b51053d5894a68bef3b3d2c9e3e6b1e69484a5989c3ebcc980`).
It contains no diagnostic helper. Its actual UI showed no diagnostic controls,
refused all three diagnostic commands, and passed exact real-file prose autosave
and Undo with zero alerts and a normal close. It was not installed over the
owner's open editor.

Validation found a transient EAGAIN while reopening a private copy-recovery
journal. A real held-writer regression first failed; bounded read-only lock
acquisition now tolerates a brief writer. Each attempt reopens and validates the
private directory and acquires the same lock. Persistent contention and unsafe
permissions still refuse; no publication or acknowledgement is replayed. Both
new controls, all 57 default host tests and 20 full parallel repeats pass without
instrumentation. Optional host/helper logic tests pass 61/14; the preserved fixed
guest diagnostic builds and passes 12 headless logic tests without a guest run.

The full JavaScript check passes 1,553 units, 458 tooling tests, 225 matching
Chromium cases, nine built-Pages cases and four local D1 cases. A recovery timing
fixture initially failed: timers created before clock installation could escape
the later virtual pause. A direct timer control reproduced that behavior. Moving
the existing installation before application boot preserves every recovery
assertion; both composition cases then passed three repetitions each and the
full suite. This changed test setup, not the application saving behavior.

The original production-capability union test also caught a diagnostic file in
its directory. The definition now lives solely inside the explicit diagnostic
config; the existing test was not relaxed. A source guard was adjusted only to
accept the formatter's line break before the same exact evidence include.

## Boundaries

- Diagnostic code requires an optional Cargo feature, separate capability/config
  and frontend build flag. The normal capability grants no new command. The normal
  product runtime remains disabled. No document text, import or HTML is compiled
  or executed by this renderer; it accepts one exact marker in the synthetic note
  and runs the existing build-time constant fixture.
- Tests used a private local X11 display and disposable application data. This
  does not establish native Wayland presentation, fractional scaling, complex IME,
  arbitrary authored snapshots/imports, multiple components, hostile code or the
  complete permission/resource/cleanup matrix. WebDriver observed the editor;
  the child retained disabled automation and inspector settings.
- Geometry uses full visibility checks, ordered layout messages and a short lease.
  The observed scroll/resize behavior does not prove zero overdraw between layout
  updates. A failed cleanup during unmount can still lose its frontend retry
  handle; no recovery claim is made for that failure path.
- Same-user desktop DBus/X11 authority remains the documented ADR-004 risk.
  Production distribution and security acceptance are separate gates.

Ignored receipts, source input identity, retained failed logs and exact process
ownership are indexed by `.superpowers/sdd/local-inline-fixed-proof/progress.md`.
Raw machine paths, native process records and screenshots are not published.

## Source and environment

The final 2,294-input manifest, excluding four identified reporting Markdown files
and this packet, has SHA-256
`cb8ed7f7c85a01d4ffbc116a2ae1b8dfd3003dfefa4be3853fdcc4ad0f7b2909`.
The local environment was Node24.22.1, npm11.9.0, Rust1.100.0, GTK3.24.52,
WebKitGTK2.52.6 and systemd259. The final diagnostic and default-production native
journeys were repeated after the recovery backend change. The JavaScript inputs
of the passing full check remain unchanged; current tooling and Rust checks cover
the backend delta. Independent source, frame, ACL and validation reviews found
no remaining blocker for this scoped checkpoint.

The preserved guest diagnostic's closed frozen-source list now includes the
extracted child module; a new assertion in its existing source-binding case first
failed and then passed. Its 23 synthetic driver tests and the current 458-test
tooling suite pass. This strengthens source binding and performs no guest launch.
