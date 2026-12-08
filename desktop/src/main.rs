use serde::Deserialize;
use std::{
    env,
    error::Error,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tauri::{Url, WebviewUrl, WebviewWindowBuilder, webview::{NewWindowResponse, PageLoadEvent}};

#[derive(Deserialize)]
struct Pairing {
    url: String,
    credential: String,
}

fn window_url() -> Result<Url, Box<dyn Error>> {
    // This source-checkout launcher uses the same Node executable as npm.
    // Only the private stdout pipe carries the one-use pairing credential.
    let root = env::var_os("IVORAIGE_DESKTOP_APP_ROOT").map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
    let script = root.join("scripts").join("desktop-owner.mjs");
    let mut command = Command::new(env::var_os("IVORAIGE_DESKTOP_NODE").unwrap_or("node".into()));
    command
        .arg(script)
        .args(env::args_os().skip(1))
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
    url.query_pairs_mut().append_pair("view", "desktop");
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
    let url = window_url()?;
    if diagnostics { eprintln!("ivoraige desktop: owner handed off pairing"); }
    let origin = url.origin();
    let load_origin = origin.clone();
    tauri::Builder::default()
        .runtime(tauri_runtime_wry::Wry::default())
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "workbench", WebviewUrl::External(url))
                .title("ivoraige")
                .inner_size(1180.0, 800.0)
                .min_inner_size(360.0, 420.0)
                .disable_drag_drop_handler()
                .on_navigation(move |target| target.origin() == origin)
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_page_load(move |_, payload| {
                    if diagnostics && matches!(payload.event(), PageLoadEvent::Finished)
                        && payload.url().origin() == load_origin {
                        eprintln!("ivoraige desktop: owner page finished loading");
                    }
                })
                .build()?;
            if diagnostics { eprintln!("ivoraige desktop: workbench window created"); }
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}
