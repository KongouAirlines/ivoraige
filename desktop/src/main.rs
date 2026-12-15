use serde::Deserialize;
use std::{
    env,
    error::Error,
    ffi::OsStr,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tauri::{
    Manager, Url, WebviewUrl, WebviewWindowBuilder,
    webview::{NewWindowResponse, PageLoadEvent},
};

mod caption;
#[cfg(windows)]
mod instance;

#[derive(Deserialize)]
struct Pairing {
    url: String,
    credential: String,
    generation: String,
}

fn window_url(settings_only: bool) -> Result<(Url, String), Box<dyn Error>> {
    // This source-checkout launcher uses the same Node executable as npm.
    // Only the private stdout pipe carries the one-use pairing credential.
    let root = env::var_os("IVORAIGE_DESKTOP_APP_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
    let script = root.join("scripts").join("desktop-owner.mjs");
    let mut command = Command::new(env::var_os("IVORAIGE_DESKTOP_NODE").unwrap_or("node".into()));
    command
        .arg(script)
        .args(env::args_os().skip(if settings_only { 2 } else { 1 }))
        .stdin(Stdio::null())
        .stdout(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().ok_or("Missing owner channel")?).read_line(&mut line)?;
    let pair: Pairing = serde_json::from_str(&line)
        .map_err(|_| "No pairing from the local owner. Check the launcher output.")?;
    let mut url = Url::parse(&pair.url)?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || pair.credential.len() != 43
        || !pair
            .credential
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Invalid local owner pairing".into());
    }
    // Presentation hint only; pairing and navigation permissions do not depend on it.
    url.query_pairs_mut().append_pair(
        "view",
        if settings_only {
            "desktop-settings"
        } else {
            "desktop"
        },
    );
    url.set_fragment(Some(&format!("owner={}", pair.credential)));
    // If this helper started the resident owner, it outlives the window.
    // Reap the short-lived helper on platforms where child exit needs a waiter.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok((url, pair.generation))
}

fn reveal<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

// A title change alone must never release a window. Consume only a response
// to a pending native request for that same view.
static CLOSING: [std::sync::atomic::AtomicBool; 2] = [
    std::sync::atomic::AtomicBool::new(false),
    std::sync::atomic::AtomicBool::new(false),
];
fn closing(label: &str) -> &'static std::sync::atomic::AtomicBool {
    &CLOSING[usize::from(label == "settings")]
}

fn release<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    // Reuse the page's editor and settings guards for native close, too.
    // An unresponsive renderer never acknowledges release.
    use std::sync::atomic::Ordering;
    let pending = closing(window.label());
    if pending.swap(true, Ordering::AcqRel) {
        return;
    }
    if window
        .eval(
            r#"(() => {
        const leave = new Event('beforeunload', { cancelable: true });
        const ok = window.dispatchEvent(leave) || window.confirm(
          document.documentElement.lang.startsWith('zh')
            ? '有未保存或正在提交的更改，仍要关闭此窗口吗？'
            : 'Changes may be unsaved or still saving. Close this window?');
        document.title = ok ? 'ivoraige:release-confirmed' : 'ivoraige:release-cancelled';
    })()"#,
        )
        .is_err()
    {
        pending.store(false, Ordering::Release);
    }
}

fn open_view<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    url: Url,
    settings: bool,
    diagnostics: bool,
) -> tauri::Result<()> {
    let label = if settings { "settings" } else { "workbench" };
    if let Some(existing) = app.get_webview_window(label) {
        reveal(&existing);
        return Ok(());
    }
    closing(label).store(false, std::sync::atomic::Ordering::Release);
    let origin = url.origin();
    let load_origin = origin.clone();
    let caption_origin = origin.ascii_serialization();
    let mut target = url.clone();
    target.set_query(Some("view=desktop-settings"));
    target.set_fragment(None);
    let handle = app.clone();
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title("ivoraige")
        .inner_size(
            if settings { 860.0 } else { 1180.0 },
            if settings { 700.0 } else { 800.0 },
        )
        .min_inner_size(360.0, 420.0)
        .disable_drag_drop_handler()
        .on_navigation(move |url| url.origin() == origin)
        .on_new_window(move |url, _| {
            if !settings && url == target {
                let handle = handle.clone();
                std::thread::spawn(move || {
                    if let Err(err) = open_view(&handle, url, true, diagnostics) {
                        eprintln!("ivoraige desktop: cannot open settings: {err}");
                    }
                });
            }
            NewWindowResponse::Deny
        });
    let window = caption::configure(builder, &caption_origin, diagnostics)
        .on_page_load(move |_, payload| {
            if diagnostics
                && matches!(payload.event(), PageLoadEvent::Finished)
                && payload.url().origin() == load_origin
            {
                eprintln!("ivoraige desktop: {label} page finished loading");
            }
        })
        .build()?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        let Some(window) = handle.get_webview_window(label) else {
            return;
        };
        match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                #[cfg(windows)]
                if !settings && instance::enabled("hide") && window.hide().is_ok() {
                    return;
                }
                release(&window);
            }
            #[cfg(windows)]
            tauri::WindowEvent::Resized(_) if !settings && instance::enabled("minimize") => {
                if window.is_minimized().unwrap_or(false) {
                    let _ = window.hide();
                }
            }
            _ => {}
        }
    });
    if diagnostics {
        eprintln!("ivoraige desktop: native window created");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
static QUIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn main() -> Result<(), Box<dyn Error>> {
    let diagnostics = env::var_os("IVORAIGE_DESKTOP_DIAGNOSTICS").is_some();
    let settings = env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == OsStr::new("--settings"));
    #[cfg(windows)]
    let instance = match env::var("IVORAIGE_DESKTOP_KEY") {
        Ok(key) => match instance::Instance::claim(&key, settings)? {
            Some(leader) => Some(leader),
            None => {
                if diagnostics {
                    eprintln!("ivoraige desktop: forwarded window request");
                }
                return Ok(());
            }
        },
        Err(_) => None,
    };
    if diagnostics {
        eprintln!("ivoraige desktop: requesting owner pairing");
    }
    let (url, _generation) = window_url(settings)?;
    if diagnostics {
        eprintln!("ivoraige desktop: owner handed off pairing");
    }
    let application = tauri::Builder::default()
        .runtime(tauri_runtime_wry::Wry::default())
        .setup(move |app| {
            open_view(app.handle(), url.clone(), settings, diagnostics)?;
            #[cfg(windows)]
            if let Some(instance) = instance {
                let handle = app.handle().clone();
                let mut sibling = url;
                sibling.set_fragment(None);
                instance.listen(move |intent| {
                    if intent < 2 {
                        let mut target = sibling.clone();
                        target.set_query(Some(if intent == 1 {
                            "view=desktop-settings"
                        } else {
                            "view=desktop"
                        }));
                        if let Err(err) = open_view(&handle, target, intent == 1, diagnostics) {
                            eprintln!("ivoraige desktop: cannot open view: {err}");
                        }
                    } else {
                        for window in handle.webview_windows().values() {
                            if intent == 2 && window.is_visible().unwrap_or(true) {
                                continue;
                            }
                            reveal(window);
                            if intent == 3 {
                                release(window);
                            }
                        }
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())?;
    application.run(move |_app, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::ExitRequested { api, .. } = _event {
            use std::sync::atomic::Ordering;
            let windows = _app.webview_windows();
            if !windows.is_empty() {
                api.prevent_exit();
                if QUIT.swap(true, Ordering::AcqRel) { return; }
                // Ask once before touching any editor or requesting host shutdown.
                if env::var_os("IVORAIGE_QUIT_DESKTOP_ONLY").is_none() {
                    if let Some(window) = windows.values().next() {
                        reveal(window);
                        if window.eval(r#"document.title = window.confirm(
                          document.documentElement.lang.startsWith('zh')
                          ? '退出 ivoraige 并停止后台？运行中的任务和其他入口将受影响。'
                          : 'Quit ivoraige and stop its host? This affects running tasks and other clients.')
                          ? 'ivoraige:quit-confirmed' : 'ivoraige:quit-cancelled'"#).is_err() {
                            QUIT.store(false, Ordering::Release);
                        }
                    }
                } else {
                    for window in windows.values() { reveal(window); release(window); }
                }
            } else if QUIT.swap(false, Ordering::AcqRel)
                && env::var_os("IVORAIGE_QUIT_DESKTOP_ONLY").is_none() {
                let script = PathBuf::from(env::var_os("IVORAIGE_DESKTOP_APP_ROOT").unwrap_or_default())
                    .join("scripts").join("desktop-stop.mjs");
                let result = Command::new(env::var_os("IVORAIGE_DESKTOP_NODE").unwrap_or("node".into()))
                    .arg(script).arg(&_generation)
                    .args(env::args_os().skip(if settings { 2 } else { 1 })).status();
                if !result.is_ok_and(|s| s.success()) {
                    eprintln!("ivoraige desktop: shutdown not confirmed, check host state");
                }
            }
        }
    });
    Ok(())
}
