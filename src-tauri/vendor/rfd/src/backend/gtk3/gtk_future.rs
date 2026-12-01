use super::utils::GtkGlobalThread;

use std::pin::Pin;
use std::sync::{Arc, Mutex};

use std::task::{Context, Poll, Waker};

use super::AsGtkDialog;

struct FutureState<R, D> {
    waker: Option<Waker>,
    data: Option<R>,
    dialog: Option<D>,
}

unsafe impl<R, D> Send for FutureState<R, D> {}

pub(super) struct GtkDialogFuture<R, D> {
    state: Arc<Mutex<FutureState<R, D>>>,
}

unsafe impl<R, D> Send for GtkDialogFuture<R, D> {}

impl<R: Default + 'static, D: AsGtkDialog + 'static> GtkDialogFuture<R, D> {
    pub fn new<B, F>(build: B, cb: F) -> Self
    where
        B: FnOnce() -> D + Send + 'static,
        F: Fn(&mut D, i32) -> R + Send + 'static,
    {
        let state = Arc::new(Mutex::new(FutureState {
            waker: None,
            data: None,
            dialog: None,
        }));

        {
            let state = state.clone();
            let callback = {
                let state = state.clone();

                move |res_id| {
                    let mut state = state.lock().unwrap();

                    if let Some(mut dialog) = state.dialog.take() {
                        state.data = Some(cb(&mut dialog, res_id));
                    }

                    if let Some(waker) = state.waker.take() {
                        waker.wake();
                    }
                }
            };

            GtkGlobalThread::instance().run(move || {
                let mut state = state.lock().unwrap();
                state.dialog = Some(build());

                unsafe {
                    let dialog = state.dialog.as_ref().unwrap();
                    dialog.show();

                    let ptr = dialog.gtk_dialog_ptr();
                    connect_response(ptr as *mut _, callback);
                }
            });
        }

        Self { state }
    }
}

impl<R, D> std::future::Future for GtkDialogFuture<R, D> {
    type Output = R;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut state = self.state.lock().unwrap();

        if state.data.is_some() {
            Poll::Ready(state.data.take().unwrap())
        } else {
            state.waker = Some(cx.waker().clone());
            Poll::Pending
        }
    }
}

use gobject_sys::GCallback;
use gtk_sys::{GtkDialog, GtkResponseType};
use std::ffi::c_void;
use std::os::raw::c_char;

unsafe fn connect_raw<F>(
    receiver: *mut gobject_sys::GObject,
    signal_name: *const c_char,
    trampoline: GCallback,
    closure: *mut F,
) {
    use std::mem;

    use glib_sys::gpointer;

    unsafe extern "C" fn destroy_closure<F>(ptr: *mut c_void, _: *mut gobject_sys::GClosure) {
        // destroy
        let _ = Box::<F>::from_raw(ptr as *mut _);
    }
    assert_eq!(mem::size_of::<*mut F>(), mem::size_of::<gpointer>());
    assert!(trampoline.is_some());
    let handle = gobject_sys::g_signal_connect_data(
        receiver,
        signal_name,
        trampoline,
        closure as *mut _,
        Some(destroy_closure::<F>),
        0,
    );
    assert!(handle > 0);
}

unsafe fn connect_response<F: Fn(GtkResponseType) + 'static>(dialog: *mut GtkDialog, f: F) {
    use std::mem::transmute;

    unsafe extern "C" fn response_trampoline<F: Fn(GtkResponseType) + 'static>(
        _this: *mut gtk_sys::GtkDialog,
        res: GtkResponseType,
        f: glib_sys::gpointer,
    ) {
        let f: &F = &*(f as *const F);

        f(res);
    }
    let f: Box<F> = Box::new(f);
    connect_raw(
        dialog as *mut _,
        b"response\0".as_ptr() as *const _,
        Some(transmute::<_, unsafe extern "C" fn()>(
            response_trampoline::<F> as *const (),
        )),
        Box::into_raw(f),
    );
}

#[cfg(test)]
mod owned_dialog_tests {
    use super::super::file_dialog::dialog_ffi::GtkFileDialog;
    use super::*;
    use std::ffi::{CStr, CString};
    use std::future::Future;
    use std::os::unix::fs::DirBuilderExt;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::mpsc;
    use std::task::Wake;
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    unsafe extern "C" fn released(data: glib_sys::gpointer, _: *mut gobject_sys::GObject) {
        let count = Arc::<AtomicUsize>::from_raw(data.cast());
        count.fetch_add(1, Ordering::SeqCst);
    }

    struct ResponseDriver {
        dialog: usize,
        expected: CString,
        response: i32,
        deadline: Instant,
        timed_out: Arc<AtomicBool>,
    }

    unsafe extern "C" fn drop_driver(data: glib_sys::gpointer) {
        drop(Box::<ResponseDriver>::from_raw(data.cast()));
    }

    unsafe extern "C" fn respond_when_selected(data: glib_sys::gpointer) -> glib_sys::gboolean {
        let driver = &*data.cast::<ResponseDriver>();
        let dialog = driver.dialog as *mut gtk_sys::GtkNativeDialog;
        let selected = gtk_sys::gtk_file_chooser_get_filename(dialog.cast());
        let ready = !selected.is_null()
            && CStr::from_ptr(selected).to_bytes() == driver.expected.as_bytes();
        glib_sys::g_free(selected.cast());
        if !ready && Instant::now() < driver.deadline {
            return glib_sys::GTRUE;
        }
        let response = if ready {
            driver.response
        } else {
            driver.timed_out.store(true, Ordering::SeqCst);
            gtk_sys::GTK_RESPONSE_CANCEL
        };
        // Exercise GtkDialogFuture's real connected response callback. Hide first
        // matches normal NativeDialog response state; never touch dialog afterward:
        // the corrected owner Drop may release it synchronously inside the callback.
        gtk_sys::gtk_native_dialog_hide(dialog);
        gobject_sys::g_signal_emit_by_name(dialog.cast(), b"response\0".as_ptr().cast(), response);
        glib_sys::GFALSE
    }

    struct WakeThread(thread::Thread);
    impl Wake for WakeThread {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }

    fn complete<F: Future>(future: F) -> F::Output {
        let mut future = std::pin::pin!(future);
        let waker = Waker::from(Arc::new(WakeThread(thread::current())));
        let mut context = Context::from_waker(&waker);
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Poll::Ready(result) = future.as_mut().poll(&mut context) {
                return result;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(!remaining.is_zero(), "GTK future completion deadline");
            thread::park_timeout(remaining);
        }
    }

    fn check_response(response: i32) {
        assert!(std::env::var_os("DISPLAY").is_some(), "Disposable X11 display required");
        let path = std::env::temp_dir().join(format!(
            "rfd-owned-future-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
        eprintln!("RFD_GTK_FUTURE_FIXTURE {}", path.display());
        let expected = path.clone();
        let delegate_released = Arc::new(AtomicUsize::new(0));
        let observed_delegate = delegate_released.clone();
        let (send, receive) = mpsc::channel();
        let future = GtkDialogFuture::new(
            move || {
                let dialog = GtkFileDialog::build_pick_folder(
                    &crate::FileDialog::new()
                        .set_title("Owned GTK future regression")
                        .set_directory(&expected),
                );
                unsafe {
                    // GTK3.24's native wrapper always creates this fallback dialog.
                    // Observe its borrowed pointer without adding a strong reference.
                    // Native-object weak notification is NOT sufficient: run_dispose
                    // already notifies native weakrefs in the broken destroy-only path.
                    let quark = glib_sys::g_quark_from_static_string(
                        b"gtk-file-chooser-delegate\0".as_ptr().cast(),
                    );
                    let delegate = gobject_sys::g_object_get_qdata(dialog.ptr.cast(), quark);
                    if !delegate.is_null() {
                        gobject_sys::g_object_weak_ref(
                            delegate.cast(),
                            Some(released),
                            Arc::into_raw(observed_delegate).cast_mut().cast(),
                        );
                    }
                    // The queued response driver runs only after this builder has
                    // returned and GtkDialogFuture has installed connect_response.
                    let _ = send.send((dialog.ptr as usize, !delegate.is_null()));
                }
                dialog
            },
            |dialog, response| {
                let path = if response == gtk_sys::GTK_RESPONSE_ACCEPT {
                    dialog.get_result()
                } else {
                    None
                };
                (response, path)
            },
        );
        let (dialog, has_delegate) = receive.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(has_delegate, "Real native fallback delegate required");
        let timed_out = Arc::new(AtomicBool::new(false));
        let driver = ResponseDriver {
            dialog,
            expected: CString::new(path.to_str().unwrap()).unwrap(),
            response,
            deadline: Instant::now() + Duration::from_secs(5),
            timed_out: timed_out.clone(),
        };
        GtkGlobalThread::instance().run(move || unsafe {
            glib_sys::g_timeout_add_full(
                glib_sys::G_PRIORITY_DEFAULT,
                10,
                Some(respond_when_selected),
                Box::into_raw(Box::new(driver)).cast(),
                Some(drop_driver),
            );
        });
        let (actual_response, result): (i32, Option<PathBuf>) = complete(future);
        // A queued barrier observes after the entire response callback returns,
        // including GtkFileDialog::drop. Never unref a raw pointer after completion.
        let releases = GtkGlobalThread::instance()
            .run_blocking(move || delegate_released.load(Ordering::SeqCst));
        assert!(!timed_out.load(Ordering::SeqCst), "Selected folder readiness deadline");
        assert_eq!(actual_response, response);
        if response == gtk_sys::GTK_RESPONSE_ACCEPT {
            let selected = result.expect("Accepted result must own the selected path");
            assert_eq!(selected, path);
            assert!(selected.is_dir(), "Owned path survives dialog release");
        } else {
            assert!(result.is_none(), "Cancellation cannot publish a selected path");
        }
        assert_eq!(releases, 1, "Future callback must release its internal GTK dialog exactly once");
        // Retain the owned private fixture for inspection, including failed runs.
    }

    #[test]
    #[ignore = "requires disposable X11 display"]
    fn gtk_owned_future_accept_releases_internal_dialog_and_owns_result() {
        check_response(gtk_sys::GTK_RESPONSE_ACCEPT);
    }

    #[test]
    #[ignore = "requires disposable X11 display"]
    fn gtk_owned_future_cancel_releases_internal_dialog_without_result() {
        check_response(gtk_sys::GTK_RESPONSE_CANCEL);
    }
}
