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

// On Windows, redirected standard handles received from the launcher may
// themselves be inheritable. Supplying a new child stderr does not clear that
// flag. The desktop keeps its own streams, but neither its resident nor a
// WebView process may keep the caller's output pipes or files open.
#[cfg(windows)]
fn isolate_launcher_streams() -> std::io::Result<()> {
    use std::os::windows::io::{AsRawHandle, RawHandle};

    const FILE_TYPE_DISK: u32 = 1;
    const FILE_TYPE_PIPE: u32 = 3;
    const HANDLE_FLAG_INHERIT: u32 = 1;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileType(handle: RawHandle) -> u32;
        fn SetHandleInformation(handle: RawHandle, mask: u32, flags: u32) -> i32;
    }

    // SAFETY: These borrowed handles belong to this process. No stream is
    // closed or replaced. We only clear inheritance on a file or pipe, before
    // starting the owner or creating the window.
    for handle in [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ] {
        if matches!(unsafe { GetFileType(handle) }, FILE_TYPE_DISK | FILE_TYPE_PIPE)
            && unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) } == 0
        {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(())
}

fn owner_response(settings_only: bool, observe: bool) -> Result<String, Box<dyn Error>> {
    // Installed and source launchers supply the matching Node executable.
    // Only the private stdout pipe carries the one-use pairing credential.
    let root = env::var_os("IVORAIGE_DESKTOP_APP_ROOT").map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
    let script = root.join("scripts").join("desktop-owner.mjs");
    let mut command = Command::new(env::var_os("IVORAIGE_DESKTOP_NODE").unwrap_or("node".into()));
    command
        .arg(script)
        .args(env::args_os().skip(if settings_only { 2 } else { 1 }))
        .env("IVORAIGE_DESKTOP_OBSERVE", if observe { "1" } else { "0" })
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        isolate_launcher_streams()?;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().ok_or("Missing owner channel")?).read_line(&mut line)?;
    // If this helper started the resident owner, it outlives the window.
    // Reap the short-lived helper on platforms where child exit needs a waiter.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(line)
}

fn window_url(settings_only: bool) -> Result<(Url, String), Box<dyn Error>> {
    let line = owner_response(settings_only, false)?;
    let pair: Pairing = serde_json::from_str(&line)
        .map_err(|_| "No local owner pairing. Check the selected data directory and host status.")?;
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
    Ok((url, pair.generation))
}

fn reveal<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

// A title change alone must never release a window. Consume only a response
// to a pending native request for that same view.
enum Close {
    Window,
    #[cfg(windows)]
    Group(instance::Batch),
}

impl Close {
    fn answer(self, _ok: bool) {
        #[cfg(windows)]
        if let Close::Group(batch) = self {
            batch.lock().unwrap().answer(_ok);
        }
    }
}

type Pending = std::sync::Mutex<Option<Close>>;
static CLOSING: [Pending; 2] = [Pending::new(None), Pending::new(None)];
fn closing(label: &str) -> &'static Pending {
    &CLOSING[usize::from(label == "settings")]
}

fn release<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    request_close(window, Close::Window, false);
}

fn request_close<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    reason: Close,
    reconnect: bool,
) {
    let pending = closing(window.label());
    {
        let mut current = pending.lock().unwrap();
        if current.is_some() {
            reason.answer(false);
            return;
        }
        *current = Some(reason);
    }
    if window
        .eval(
            &r#"(() => {
        const leave = new CustomEvent('beforeunload', { cancelable: true, detail: {} });
        const clean = window.dispatchEvent(leave);
        const zh = document.documentElement.lang.startsWith('zh');
        if (leave.detail.busy) {
          window.alert(zh ? '正在保存，请稍后再关闭。' : 'Saving changes. Try closing again when saving finishes.');
        }
        const prompt = RECONNECT ? (zh
          ? '后台已切换。放弃此窗口未保存的更改并重新连接吗？取消可保留原窗口。'
          : 'The host changed. Discard unsaved changes and reconnect? Cancel to keep this window.')
          : (zh
          ? '放弃未保存的更改并关闭此窗口吗？'
          : 'Discard unsaved changes and close this window?');
        const ok = !leave.detail.busy && (clean || window.confirm(prompt));
        document.title = ok ? 'ivoraige:release-confirmed' : 'ivoraige:release-cancelled';
    })()"#.replace("RECONNECT", if reconnect { "true" } else { "false" }),
        )
        .is_err()
    {
        if let Some(reason) = pending.lock().unwrap().take() {
            reason.answer(false);
        }
    }
}

#[cfg(windows)]
fn env_minimize_once<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    static FIRST: std::sync::Once = std::sync::Once::new();
    FIRST.call_once(|| { let _ = window.minimize(); });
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
    if let Some(previous) = closing(label).lock().unwrap().take() {
        previous.answer(false);
    }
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
    #[cfg(windows)]
    if !settings && env::var_os("IVORAIGE_DESKTOP_MINIMIZED").is_some() {
        env_minimize_once(&window);
    }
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
        eprintln!("ivoraige desktop: requesting owner pairing (pid {})", std::process::id());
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
                instance.listen(&_generation, move |intent| {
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
                        let windows = handle.webview_windows();
                        let batch = if intent >= 3 {
                            instance::Reply::begin(windows.len())
                        } else {
                            None
                        };
                        for window in windows.values() {
                            if intent == 2 && window.is_visible().unwrap_or(true) {
                                continue;
                            }
                            reveal(window);
                            if let Some(batch) = &batch {
                                request_close(window, Close::Group(batch.clone()), intent == 4);
                            } else if intent == 3 {
                                release(window);
                            }
                        }
                    }
                })?;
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
