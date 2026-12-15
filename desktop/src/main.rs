use serde::Deserialize;
use std::{
    env,
    error::Error,
    ffi::OsStr,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder, webview::{NewWindowResponse, PageLoadEvent}};

mod caption;

#[derive(Deserialize)]
struct Pairing {
    url: String,
    credential: String,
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

fn window_url(settings_only: bool) -> Result<Url, Box<dyn Error>> {
    // Installed and source launchers supply the matching Node executable.
    // Only the private stdout pipe carries the one-use pairing credential.
    let root = env::var_os("IVORAIGE_DESKTOP_APP_ROOT").map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
    let script = root.join("scripts").join("desktop-owner.mjs");
    let mut command = Command::new(env::var_os("IVORAIGE_DESKTOP_NODE").unwrap_or("node".into()));
    command
        .arg(script)
        .args(env::args_os().skip(if settings_only { 2 } else { 1 }))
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
    url.query_pairs_mut().append_pair("view", if settings_only { "desktop-settings" } else { "desktop" });
    url.set_fragment(Some(&format!("owner={}", pair.credential)));
    // If this helper started the resident owner, it outlives the window.
    // Reap the short-lived helper on platforms where child exit needs a waiter.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(url)
}

fn main() -> Result<(), Box<dyn Error>> {
    // Optional diagnostic milestones contain neither the URL nor its pairing fragment.
    let diagnostics = env::var_os("IVORAIGE_DESKTOP_DIAGNOSTICS").is_some();
    if diagnostics { eprintln!("ivoraige desktop: requesting owner pairing (pid {})", std::process::id()); }
    let settings_only = env::args_os().nth(1).is_some_and(|arg| arg == OsStr::new("--settings"));
    let url = window_url(settings_only)?;
    if diagnostics { eprintln!("ivoraige desktop: owner handed off pairing"); }
    let origin = url.origin();
    let load_origin = origin.clone();
    let caption_origin = origin.ascii_serialization();
    tauri::Builder::default()
        .runtime(tauri_runtime_wry::Wry::default())
        .setup(move |app| {
            let expected_settings = {
                let mut settings_url = url.clone();
                settings_url.set_query(Some("view=desktop-settings"));
                settings_url.set_fragment(None);
                settings_url
            };
            let app_handle = app.handle().clone();
            let builder = WebviewWindowBuilder::new(app,
                if settings_only { "settings" } else { "workbench" }, WebviewUrl::External(url))
                .title("ivoraige")
                .inner_size(if settings_only { 860.0 } else { 1180.0 }, if settings_only { 700.0 } else { 800.0 })
                .min_inner_size(360.0, 420.0)
                .disable_drag_drop_handler()
                .on_navigation(move |target| target.origin() == origin);
            let builder = caption::configure(builder, &caption_origin, diagnostics);
            let builder = if settings_only {
                builder.on_new_window(|_, _| NewWindowResponse::Deny)
            } else {
                builder.on_new_window(move |target, features| {
                    // This is one exact same-owner view, not generic popup/IPC access.
                    if target != expected_settings {
                        return NewWindowResponse::Deny;
                    }
                    if let Some(window) = app_handle.get_webview_window("settings") {
                        let _ = window.show();
                        let _ = window.set_focus();
                        return NewWindowResponse::Deny;
                    }
                    let settings_origin = target.origin();
                    let settings_caption_origin = settings_origin.ascii_serialization();
                    let settings = WebviewWindowBuilder::new(&app_handle, "settings", WebviewUrl::External(target))
                        .window_features(features)
                        .title("ivoraige")
                        .inner_size(860.0, 700.0)
                        .min_inner_size(360.0, 420.0)
                        .on_navigation(move |url| url.origin() == settings_origin)
                        .on_new_window(|_, _| NewWindowResponse::Deny);
                    let settings = caption::configure(settings, &settings_caption_origin, diagnostics);
                    match settings.build() {
                            Ok(window) => NewWindowResponse::Create { window },
                            Err(error) => {
                                eprintln!("ivoraige desktop: unable to open settings: {error}");
                                NewWindowResponse::Deny
                            }
                        }
                })
            };
            builder
                .on_page_load(move |_, payload| {
                    if diagnostics && matches!(payload.event(), PageLoadEvent::Finished)
                        && payload.url().origin() == load_origin {
                        eprintln!("ivoraige desktop: {} page finished loading", if settings_only { "settings" } else { "workbench" });
                    }
                })
                .build()?;
            if diagnostics { eprintln!("ivoraige desktop: native window created"); }
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}
