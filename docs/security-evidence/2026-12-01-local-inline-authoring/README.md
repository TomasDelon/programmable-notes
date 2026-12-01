# Local authored React checkpoint

The optional Linux build rendered two authored counters inside a note in the
existing editor window. Both ran in one service. The test note imported a local
JSX component, which imported a TypeScript module. The vault had more than 32
files. The compiler requested only the modules it resolved and used the scoped
vault reader to verify disk source digests. Open modules can supply accepted
editor text through the existing read-only projection.

Physical clicks changed the counters independently. A prose edit and Undo
wrote the expected BOM and CRLF bytes and preserved component state. An
independent same-size edit to the imported module rebuilt both views within the
same service. Switching notes stopped the service. In a separate test, Tab and
typing worked inside the native field and Tab returned to the editor. Resizing
the window partially clipped a component, and restoring the size preserved
the count and the field's text. Explicit Stop and normal close completed.

The tested build denied popup and confirmation dialogs, refused fetches of a
synthetic local file and loopback server, and exposed no editor bridge to the
component. A positive control reached the loopback server outside the child.
The editor rejected the legacy preview route while the inline runtime owned
the service. The actual service ran with the existing resource limits and a
distinct network namespace. The test observed seccomp and NoNewPrivileges
on a WebKit process. During a separate sustained CPU test the editor saved to
disk, and Stop cleared the cgroup and all eight tracked process identities.

Both memory workload attempts recorded an OOM result from the user systemd
manager for the exact service. Each preserved editor autosave and showed a new
counter after Rebuild. Both journeys timed out at the final navigation step.
The desktop reported the test service's OOM and the remaining busy expiry test
was stopped. A later idle test used about 62 MiB and confirmed the 60-second
systemd lifetime, cleanup of eight tracked processes and a physical click
after Rebuild. Full memory pressure recovery remains open.

On the same optional build, a separate test stopped the verified main process
of its own disposable preview service by signal. The user systemd journal
confirmed the signal result for that exact unit. The service had about 55 MiB
resident in its cgroup near exit and zero OOM events. All eight tracked
processes were gone within 80 ms of the cleanup check starting. A physical click
worked after Rebuild. Switching notes collected the replacement service,
the next note autosaved, and normal close completed.

These are results from a disposable vault and a private X11 display on the
local machine. The editor used WebDriver, and the child used physical input
and screenshot observations. The tests cover scale 1. The optional helper and
permissions remain gated, and general authored React remains disabled in the
default package. Full A09–A11 acceptance still requires the installed candidate,
remaining permission and process checks, and independent review. Exact binary
identities and individual outcomes are recorded in [results.json](results.json).
