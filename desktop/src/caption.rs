use tauri::{Runtime, WebviewWindowBuilder};

pub fn configure<'a, R: Runtime, M: tauri::Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    origin: &str,
    title: &'static str,
    diagnostics: bool,
) -> WebviewWindowBuilder<'a, R, M> {
    let owner_origin = origin.to_owned();
    let scope = serde_json::to_string(origin).expect("A URL origin is serializable");
    let script = format!("(() => {{ const ownerOrigin = {scope}; {} }})();", include_str!("caption.js"));
    builder.decorations(false).initialization_script(script).on_document_title_changed(move |window, signal| {
        // This reuses the Windows-only, origin-locked presentation channel.
        // Never enable Tauri IPC/capabilities for the HTTP owner page.
        let Some((action, sequence)) = signal.strip_prefix("ivoraige:window:").and_then(|s| s.split_once(':')) else {
            return;
        };
        if !matches!(sequence, "0" | "1")
            || !window.url().is_ok_and(|url| url.origin().ascii_serialization() == owner_origin)
        {
            return;
        }
        let result = match action {
            "drag" => window.start_dragging(),
            "minimize" => window.minimize(),
            "maximize" => window.is_maximized().and_then(|maximized| {
                if maximized { window.unmaximize() } else { window.maximize() }
            }),
            "close" => window.close(),
            "ready" => {
                if diagnostics && matches!(window.is_decorated(), Ok(false)) {
                    eprintln!("ivoraige desktop: {} integrated window controls ready", window.label());
                }
                Ok(())
            }
            _ => return,
        };
        if diagnostics && result.is_err() {
            eprintln!("ivoraige desktop: {} window action failed", window.label());
        }
        if action != "close" {
            let _ = window.set_title(title);
        }
    })
}
