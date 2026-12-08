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

#[cfg(windows)]
mod caption;

#[derive(Deserialize)]
struct Pairing {
    url: String,
    credential: String,
}

fn window_url(settings_only: bool) -> Result<Url, Box<dyn Error>> {
    // This source-checkout launcher uses the same Node executable as npm.
    // Only the private stdout pipe carries the one-use pairing credential.
    let root = env::var_os("IVORAIGE_DESKTOP_APP_ROOT").map(PathBuf::from)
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
    if diagnostics { eprintln!("ivoraige desktop: requesting owner pairing"); }
    let settings_only = env::args_os().nth(1).is_some_and(|arg| arg == OsStr::new("--settings"));
    let url = window_url(settings_only)?;
    if diagnostics { eprintln!("ivoraige desktop: owner handed off pairing"); }
    let origin = url.origin();
    let load_origin = origin.clone();
    #[cfg(windows)]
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
            let title = if settings_only { "ivoraige 设置" } else { "ivoraige" };
            let builder = WebviewWindowBuilder::new(app,
                if settings_only { "settings" } else { "workbench" }, WebviewUrl::External(url))
                .title(title)
                .inner_size(if settings_only { 860.0 } else { 1180.0 }, if settings_only { 700.0 } else { 800.0 })
                .min_inner_size(360.0, 420.0)
                .disable_drag_drop_handler()
                .on_navigation(move |target| target.origin() == origin);
            #[cfg(windows)]
            let builder = caption::configure(builder, &caption_origin, title, diagnostics);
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
                    #[cfg(windows)]
                    let settings_caption_origin = settings_origin.ascii_serialization();
                    let settings = WebviewWindowBuilder::new(&app_handle, "settings", WebviewUrl::External(target))
                        .window_features(features)
                        .title("ivoraige 设置")
                        .inner_size(860.0, 700.0)
                        .min_inner_size(360.0, 420.0)
                        .on_navigation(move |url| url.origin() == settings_origin)
                        .on_new_window(|_, _| NewWindowResponse::Deny);
                    #[cfg(windows)]
                    let settings = caption::configure(settings, &settings_caption_origin, "ivoraige 设置", diagnostics);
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
