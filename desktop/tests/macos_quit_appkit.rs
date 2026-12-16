#[cfg(target_os = "macos")]
#[path = "../src/mac_quit.rs"]
mod mac_quit;
#[cfg(target_os = "macos")]
#[path = "../src/quit_flow.rs"]
mod quit_flow;

// The ordinary test command never starts a graphical fixture. CI supplies a
// fresh directory and explicitly runs this integration target on macOS.
fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var_os("IVORAIGE_QUIT_TEST_DIR").is_some() {
        fixture::run();
    }
}

#[cfg(target_os = "macos")]
fn app_root() -> std::path::PathBuf {
    std::env::var_os("IVORAIGE_QUIT_TEST_DIR").unwrap().into()
}

#[cfg(target_os = "macos")]
fn reveal<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

#[cfg(target_os = "macos")]
fn closing(_: &str) -> &'static std::sync::Mutex<Option<()>> {
    // The fixture only exercises the application menu, with no prior
    // independent native close request.
    static NONE: std::sync::Mutex<Option<()>> = std::sync::Mutex::new(None);
    &NONE
}

#[cfg(target_os = "macos")]
mod fixture {
    use super::{app_root, mac_quit};
    use objc2::{MainThreadMarker, rc::Retained};
    use objc2_app_kit::{
        NSApplication, NSButton, NSEventModifierFlags, NSTextField, NSView, NSWindow,
    };
    use std::{
        env, fs,
        io::Write,
        panic::{AssertUnwindSafe, catch_unwind},
        process::{self, Command},
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
        thread,
        time::{Duration, Instant},
    };
    use tauri::{
        AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, webview::PageLoadEvent,
    };
    use tauri_runtime_wry::Wry;

    const GENERATION: &str = "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb";
    const LABELS: [&str; 2] = ["workbench", "settings"];
    const DRAFT: &str = "unchanged draft from the WebView";
    const REASON: &str = "The host reported that it could not stop safely.";
    const HTML: &str = r#"<!doctype html><html lang="en"><meta charset="utf-8">
      <textarea id="draft"></textarea>
      <script>
        window.addEventListener('beforeunload', event => {
          if (document.getElementById('draft').value) event.preventDefault();
        });
      </script></html>"#;

    pub(super) fn run() {
        let dir = app_root();
        let args: Vec<_> = env::args_os().skip(1).collect();
        if env::var_os("IVORAIGE_DESKTOP_STOP_RESULT").is_some_and(|value| value == "1") {
            assert_eq!(args.len(), 4);
            assert_eq!(args[0], dir.join("scripts/desktop-stop.mjs").as_os_str());
            assert_eq!(args[1], GENERATION);
            assert_eq!(args[2], "--data-dir");
            assert_eq!(args[3], dir.as_os_str());
            let mut log = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("requests"))
                .unwrap();
            writeln!(&mut log, "{GENERATION}").unwrap();
            process::exit(4); // The private helper's blocked status.
        }
        if args.first().is_some_and(|arg| arg == "--data-dir") {
            run_application();
            return;
        }

        let exe = env::current_exe().unwrap();
        let status = Command::new(&exe)
            .env("IVORAIGE_DESKTOP_NODE", &exe)
            .env_remove("IVORAIGE_QUIT_DESKTOP_ONLY")
            .arg("--data-dir")
            .arg(&dir)
            .status()
            .unwrap();
        assert!(status.success(), "native quit fixture failed: {status}");
        let requests = fs::read_to_string(dir.join("requests")).unwrap();
        assert_eq!(
            requests.lines().collect::<Vec<_>>(),
            [GENERATION, GENERATION],
            "only the initial stop and explicit retry may contact the host"
        );
        println!("AppKit blocked quit retained both drafts and retried only on request");
    }

    fn run_application() {
        let allow_exit = Arc::new(AtomicBool::new(false));
        let approval = allow_exit.clone();
        let mut app = tauri::Builder::default()
            .runtime(Wry::default())
            .menu(mac_quit::menu)
            .on_menu_event(|app, event| {
                if event.id().as_ref() == mac_quit::MENU_ID {
                    mac_quit::start(app, GENERATION, false);
                }
            })
            .register_uri_scheme_protocol("quit-fixture", |_, _| {
                tauri::http::Response::builder()
                    .header("Content-Type", "text/html; charset=utf-8")
                    .body(HTML.as_bytes())
                    .unwrap()
            })
            .setup(move |app| {
                let url = Url::parse("quit-fixture://localhost/")?;
                let (ready, loaded) = mpsc::channel();
                for label in LABELS {
                    let ready = ready.clone();
                    WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url.clone()))
                        .title(label)
                        .on_page_load(move |_, page| {
                            if matches!(page.event(), PageLoadEvent::Finished)
                                && page.url().scheme() == "quit-fixture"
                            {
                                let _ = ready.send(label);
                            }
                        })
                        .build()?;
                }
                let app = app.handle().clone();
                thread::spawn(move || {
                    if catch_unwind(AssertUnwindSafe(|| {
                        let mut labels = [
                            loaded
                                .recv_timeout(Duration::from_secs(10))
                                .expect("first WebView never loaded"),
                            loaded
                                .recv_timeout(Duration::from_secs(10))
                                .expect("second WebView never loaded"),
                        ];
                        labels.sort_unstable();
                        assert_eq!(labels, ["settings", "workbench"]);
                        exercise(&app, &approval);
                    }))
                    .is_err()
                    {
                        app.exit(1);
                    }
                });
                Ok(())
            })
            .build(tauri::generate_context!())
            .unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Regular);
        let expected_exit = Arc::new(AtomicBool::new(false));
        let observed = expected_exit.clone();
        let code = app.run_return(move |_, event| {
            if matches!(event, RunEvent::ExitRequested { code: Some(0), .. })
                && allow_exit.load(Ordering::Acquire)
            {
                observed.store(true, Ordering::Release);
            }
        });
        assert_eq!(code, 0);
        assert!(
            expected_exit.load(Ordering::Acquire),
            "the application exited before the final draft confirmation"
        );
    }

    fn exercise(app: &AppHandle, allow_exit: &AtomicBool) {
        for label in LABELS {
            let value = serde_json::to_string(&format!("{label}: {DRAFT}")).unwrap();
            assert_eq!(
                evaluate(
                    app,
                    label,
                    format!("document.getElementById('draft').value = {value}")
                ),
                format!("{label}: {DRAFT}"),
            );
        }
        assert_drafts(app);
        on_main(app, || {
            let native = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
            let menu = native
                .mainMenu()
                .unwrap()
                .itemAtIndex(0)
                .unwrap()
                .submenu()
                .unwrap();
            let shortcuts: Vec<_> = (0..menu.numberOfItems())
                .filter(|&index| {
                    let item = menu.itemAtIndex(index).unwrap();
                    item.keyEquivalent().to_string() == "q"
                        && item.keyEquivalentModifierMask() == NSEventModifierFlags::Command
                })
                .collect();
            assert_eq!(
                shortcuts.len(),
                1,
                "there must be one application-owned command-Q"
            );
            menu.performActionForItemAtIndex(shortcuts[0]);
        });
        click(app, "Stop Host and Quit", "", None);
        assert_drafts(app);
        let first_rejection = click(app, "Retry Stop", REASON, None);
        assert_drafts(app);
        let second_rejection = click(app, "Quit Desktop Only", REASON, Some(first_rejection));
        assert_drafts(app);
        allow_exit.store(true, Ordering::Release);
        click(
            app,
            "Discard Changes and Close",
            "Some changes have not been saved.",
            Some(second_rejection),
        );
    }

    fn assert_drafts(app: &AppHandle) {
        for label in LABELS {
            assert_eq!(
                evaluate(
                    app,
                    label,
                    "document.getElementById('draft')?.value ?? null"
                ),
                format!("{label}: {DRAFT}"),
                "lost draft in {label}",
            );
        }
    }

    fn evaluate(app: &AppHandle, label: &str, script: impl Into<String>) -> String {
        let window = app
            .get_webview_window(label)
            .expect("draft window must stay open");
        let (send, receive) = mpsc::channel();
        window
            .eval_with_callback(script, move |value| {
                let _ = send.send(value);
            })
            .unwrap();
        let result = receive
            .recv_timeout(Duration::from_secs(5))
            .expect("WebView did not respond");
        serde_json::from_str(&result).expect("WebView draft value missing")
    }

    fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> T {
        let (send, receive) = mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = send.send(f());
        })
        .unwrap();
        receive
            .recv_timeout(Duration::from_secs(5))
            .expect("AppKit main thread did not respond")
    }

    fn click(
        app: &AppHandle,
        title: &'static str,
        reason: &'static str,
        previous: Option<isize>,
    ) -> isize {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let handle = app.clone();
            if let Some(number) = on_main(app, move || {
                for window in handle.webview_windows().values() {
                    // SAFETY: the fixture owns this window and reads its sheet
                    // on AppKit's main thread without retaining the raw pointer.
                    let native =
                        unsafe { window.ns_window().unwrap().cast::<NSWindow>().as_ref() }.unwrap();
                    let Some(sheet) = native.attachedSheet() else {
                        continue;
                    };
                    let number = sheet.windowNumber();
                    if !sheet.isVisible() || number <= 0 || Some(number) == previous {
                        continue;
                    }
                    let Some(view) = sheet.contentView() else {
                        continue;
                    };
                    let mut labels = Vec::new();
                    let mut buttons = Vec::new();
                    read_controls(view, &mut labels, &mut buttons);
                    let Some(button) = buttons
                        .iter()
                        .find(|button| button.title().to_string() == title)
                    else {
                        continue;
                    };
                    if !reason.is_empty() {
                        assert!(
                            labels.iter().any(|label| label.contains(reason)),
                            "unexpected sheet text: {labels:?}"
                        );
                    }
                    if reason == REASON {
                        assert!(
                            buttons
                                .iter()
                                .any(|button| button.title().to_string() == "Keep Windows Open")
                        );
                    }
                    // SAFETY: this enabled button belongs to our own alert.
                    // No sender or external synthesized input is used.
                    unsafe { button.performClick(None) };
                    return Some(number);
                }
                None
            }) {
                return number;
            }
            assert!(Instant::now() < deadline, "sheet never offered {title}");
            thread::sleep(Duration::from_millis(50));
        }
    }

    fn read_controls(
        view: Retained<NSView>,
        labels: &mut Vec<String>,
        buttons: &mut Vec<Retained<NSButton>>,
    ) {
        if let Ok(label) = view.clone().downcast::<NSTextField>() {
            labels.push(label.stringValue().to_string());
        }
        if let Ok(button) = view.clone().downcast::<NSButton>() {
            buttons.push(button);
        }
        for child in view.subviews().to_vec() {
            read_controls(child, labels, buttons);
        }
    }
}
