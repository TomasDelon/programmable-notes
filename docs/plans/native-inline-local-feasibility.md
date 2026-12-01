# Inline React on a native Wayland desktop

30 November 2026. Source review for REACT-01 and SECURITY-01. General native React remains disabled. This review involved no application run, guest launch or platform change.

The product needs one interactive component inside the existing note. The owner should be able to scroll past it, type in it, return focus to prose, and stop it while the editor continues saving. The current diagnostic embeds a supervised process inside a GTK window using XEmbed. Its fixed-fixture results cover the recorded X11 configuration. GTK restricts this mechanism to an X11 display, including when both applications use XWayland. [Fixed diagnostic](native-inline-react-v1.md) · [GTK Socket contract](https://docs.gtk.org/gtk3/class.Socket.html)

## What the current stack supports

- The pinned Wry supports a Wayland-capable webview inside a GTK container with `build_gtk(&fixed)`. The container belongs to the calling process. This API could position an editor-owned widget, but the reviewed implementation has no facility to insert the already supervised helper’s GTK widget. Wry’s Linux raw-window child path requires X11. Wayland’s standard foreign-toplevel protocol supplies a transient-parent relationship for top-level windows. [Pinned Wry API](../../src-tauri/vendor/wry/src/lib.rs) · [Wayland protocol source](https://gitlab.freedesktop.org/wayland/wayland-protocols/-/blob/main/unstable/xdg-foreign/xdg-foreign-unstable-v2.xml)
- In the existing design the supervisor starts the helper in a dedicated unit and verifies its network namespace and resource limits before supplying HTML. The helper owns the WebKit UI process and its descendants. A second WebKitGTK view created by the editor would need a way to establish equivalent containment before the first renderer or networking process starts. Neither the pinned Wry constructor nor the reviewed WebKitGTK context API supplies that handoff. An ephemeral context and WebKit’s own sandbox address separate requirements. [Supervisor](../../native-policy/src/lib.rs) · [Pinned GTK backend](../../src-tauri/vendor/wry/src/webkitgtk/mod.rs) · [WebKitGTK context API](https://webkitgtk.org/reference/webkit2gtk/stable/class.WebContext.html)

## First Linux candidate on XWayland

Use the real editor window and the existing supervised XEmbed helper for a fixed fixture. Both GTK clients must actually open the same X11 server. That can be XWayland on a Wayland desktop. Runtime feasibility in the packaged editor still needs demonstration.

1. In a diagnostic-only host build, use Tauri’s GTK main-thread and webview accessors to attach a GTK overlay to the existing editor’s layout. Give one `GtkSocket` the size and position of a trusted placeholder between two visible paragraphs. Keep the existing editor webview and its input handlers. The GTK host must verify its display backend, realize the socket, and capture its XID itself. [Tauri 2.12.6 WebviewWindow](https://docs.rs/tauri/2.12.6/tauri/webview/struct.WebviewWindow.html)
2. Reuse the fixed helper’s plug construction, compiled fixture, browser guards and initial-publication gate in a diagnostic-only local child. Preserve the existing guest entry’s fixed UID check. The supervisor clears its environment and forwards both display addresses. Select X11 explicitly in the diagnostic child before GTK starts and verify a `GdkX11Display`. Send the socket XID only after the supervisor admits the helper. Enable no author-controlled child arguments or preview IPC. [Fixed helper](../../scripts/native-inline-react-v1/host/src/main.rs) · [Supervisor](../../native-policy/src/lib.rs)
3. The trusted editor reports the placeholder’s current viewport rectangle and visibility. Account for webview origin, zoom, GTK scale, clipped scroll ancestors, popovers and actual window allocations. Hide the socket when geometry is stale, a trusted modal covers it, or the document switches. Reject late layout messages from retired sessions. Press Tab from prose into the fixed input and back, scroll with the pointer inside it, and verify a real click changes React state. Exercise Stop and switch while the helper is attaching. Its socket and unit must be gone before a replacement starts.
4. Isolate synthetic data, application state, caches and temporary files from the owner’s normal profile. X11 clients sharing a display can interact across window boundaries. A disposable application profile alone cannot isolate the owner’s desktop. Use an isolated test display and test-only authorization for any active containment experiment. Label the actual backend and server for each observation. A fixed supervised fixture must pass layout, input, cleanup and denied-authority checks before author-authored inputs enter this path.

### Local resource observation

On 30 November 2026 at 20:20 UTC the current non-root session reported Wayland with both display variables present. Read-only host observations found 16 allowed logical CPUs, 15,729,152 KiB total memory, 6,995,628 KiB available, 86,983,376,896 bytes available in the checkout filesystem and 524,021,760 bytes available on the temporary filesystem. The user manager cgroup advertised and delegated CPU, memory and PID controllers. These observations establish available resources at that moment. They do not establish that a preview unit can start or acquire its required namespace.

Keep disposable artifacts on the checkout filesystem and recheck available resources immediately before a run. Actual admission requires a non-root helper, a distinct network namespace and NoNewPrivileges, with effective limits of 512 MiB memory, zero swap, 25% CPU, 128 tasks and 60 seconds. The helper must wait for that admission before creating WebKit or loading the fixture. The resource profile, X11 authentication, descendant cleanup and normal editor autosave require separate positive observations. [Native development handoff](../LOCAL_DEVELOPMENT_HANDOFF.md) · [Enforced policy](../../native-policy/src/lib.rs)

## Native Wayland hypothesis

A **private nested Wayland compositor** is a design hypothesis. It could let the existing supervised GTK helper draw into a bounded surface. A trusted component would present that surface in a clipped rectangle inside the real note and forward physical input only while that rectangle owns focus. First establish whether an existing, reviewable compositor component supports this arrangement on the target distribution. Building a new compositor or another editor shell would impose a substantial maintenance cost.

The existing transport delivers an HTML artifact. A presentation bridge also needs bounded frame sizes and queue depth, buffer and descriptor lifetime, scale and clipping, and reliable input and teardown. Untrusted frames must stay within the note’s rectangle. The editor must retain ownership of focus transfer, dialogs and Stop. WPE WebKit documents an alternative interface for exchanging rendered buffers and input. Adopting WPE would introduce a different WebKit port and a new package and permission-validation matrix. [WPE architecture](https://wpewebkit.org/about/architecture.html)

Any eventual local fixture belongs on the owner’s existing Linux computer with an isolated, disposable application profile and synthetic files. This source review authorized no VM or process launch. A first experiment should put a fixed counter and input between two paragraphs in the real editor, scroll and resize the note, type through normal focus and IME, and stop the renderer while an unrelated note autosaves. Record the actual display backend, process identities, unit policy and cleanup. A bounded transport and accessibility evidence are prerequisites for selecting a presentation mechanism. Authorized unsaved snapshots and imports, state across prose edits, browser permission denials, resource stress and independent installed-candidate review remain part of the full acceptance gate. [Runtime acceptance plan](native-inline-react-v1.md) · [Native security contract](../NATIVE_SECURITY.md)

## Separate local OS admission observation

A trusted Python-only transient user unit ran on the existing computer on 30
November. It had a different effective network namespace, NoNewPrivs=1, CPU
quota25%, memory512MiB, swap0 and pids128, then exited normally. This was an
OS-only probe with no application, helper, authored code or VM. Its retained
receipt is ignored at `.cache/local-acceptance/inline-local-admission.json`. It
establishes those effective settings for that one process; it does not establish
WebKit descendant containment, inline presentation, input, cleanup after hostile
code or production runtime acceptance. No system configuration changed.

## Fixed local editor proof, 1 December

The optional `local-inline-fixture` diagnostic now places the existing supervised
constant counter/input in the real editor through its existing inline renderer
interface. Native code captures one GtkSocket ID and retains the existing editor
webview inside a GTK overlay. Ordered bounded geometry messages hide the child
when clipped or stale. The baseline, native ancestry, physical interaction,
prose/state, scroll/resize, keyboard/Unicode clipboard and successful switch cleanup
observations are recorded in the [scoped packet](../security-evidence/2026-12-01-local-inline-fixed/README.md).
This establishes X11 feasibility only; authored execution and A09/A11 remain open.

To compile this diagnostic deliberately, set `VITE_NATIVE_INLINE_FIXTURE=1` and
run `npm exec tauri -- build --no-bundle --features local-inline-fixture,custom-protocol --config src-tauri/tauri.inline-fixture.conf.json -- --locked`.
The helper must remain next to that diagnostic editor. Normal packaging uses
neither the feature, config nor frontend flag. This command compiles trusted fixed
code; it does not authorize or perform a GUI or authored-code acceptance run.
