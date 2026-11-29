# Rfd 0.17.2 GTK chooser lifetime

Upstream crate: https://static.crates.io/crates/rfd/rfd-0.17.2.crate
Original SHA-256 (verified before extraction): `20dafead71c16a34e1ff357ddefc8afc11e7d51d6d2b9fbd07eaa48e3e540220`.
Original source and both upstream license texts are preserved. The archive's Cargo.lock is omitted; the application lockfile controls dependency resolution. This is a declared source fork, with the same dependency version.

The production change is in `src/backend/gtk3/file_dialog/dialog_ffi.rs`: after destroying a native file chooser, release the full reference returned by `gtk_file_chooser_native_new`. GTK3 native destroy runs disposal; the native chooser destroys its fallback dialog during finalization. Without the owned-reference release, the hidden chooser and its filesystem model remain alive and process later directory changes. The existing OS chooser, response handling, returned owned paths and caller authorization checks are preserved.

Reference: [GTK3 native destroy](https://docs.gtk.org/gtk3/method.NativeDialog.destroy.html) and [GTK 3.24.52 chooser lifetime](https://github.com/GNOME/gtk/blob/3.24.52/gtk/gtkfilechoosernative.c).

A native GObject weak notification can occur during disposal and is not alone proof of finalization. Regression evidence must observe release of the internal chooser and exercise accepted/cancelled async responses on the GTK owner thread. Installed inventory acceptance is a separate gate.
