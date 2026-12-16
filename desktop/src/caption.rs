use tauri::{Runtime, WebviewWindowBuilder};

pub fn configure<'a, R: Runtime, M: tauri::Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    origin: &str,
    _diagnostics: bool,
) -> WebviewWindowBuilder<'a, R, M> {
    let owner_origin = origin.to_owned();
    #[cfg(windows)]
    let builder = {
        let scope = serde_json::to_string(origin).expect("A URL origin is serializable");
        let script = format!(
            "(() => {{ const ownerOrigin = {scope}; {} }})();",
            include_str!("caption.js")
        );
        builder.decorations(false).initialization_script(script)
    };
    #[cfg(windows)]
    let last_title = std::sync::Mutex::new(String::from("ivoraige"));
    builder.on_document_title_changed(move |window, signal| {
        if !window
            .url()
            .is_ok_and(|url| url.origin().ascii_serialization() == owner_origin)
        {
            return;
        }
        let title: &str = signal.as_ref();
        #[cfg(target_os = "macos")]
        if crate::QUIT.load(std::sync::atomic::Ordering::Acquire) {
            use tauri::Manager;
            if title == "ivoraige:quit-cancelled" {
                crate::QUIT.store(false, std::sync::atomic::Ordering::Release);
                let _ = window.eval("document.title = 'ivoraige'");
                return;
            }
            if title == "ivoraige:quit-confirmed" {
                for view in window.app_handle().webview_windows().values() {
                    crate::reveal(view);
                    crate::release(view);
                }
                return;
            }
        }
        if matches!(
            title,
            "ivoraige:release-confirmed" | "ivoraige:release-cancelled"
        ) {
            let Some(reason) = crate::closing(window.label()).lock().unwrap().take() else {
                return;
            };
            if title == "ivoraige:release-confirmed" {
                reason.answer(window.destroy().is_ok());
                return;
            }
            reason.answer(false);
            // Restoring the previous document title can replay the close intent.
            #[cfg(windows)]
            if let Ok(saved) = last_title.lock() {
                let _ = window.set_title(&saved);
            }
            let _ = window.eval("document.title = 'ivoraige'");
            #[cfg(target_os = "macos")]
            crate::QUIT.store(false, std::sync::atomic::Ordering::Release);
            return;
        }
        if matches!(
            (window.label(), title),
            ("settings", "ivoraige Settings" | "ivoraige 设置")
                | (
                    "workbench",
                    "ivoraige · Translation workbench" | "ivoraige · 翻译工作台"
                )
        ) {
            let _ = window.set_title(title);
            #[cfg(windows)]
            if let Ok(mut saved) = last_title.lock() {
                *saved = title.to_owned();
            }
            return;
        }
        #[cfg(windows)]
        {
            let Some((action, sequence)) = title
                .strip_prefix("ivoraige:window:")
                .and_then(|s| s.split_once(':'))
            else {
                return;
            };
            if !matches!(sequence, "0" | "1") {
                return;
            }
            let result = match action {
                "drag" => window.start_dragging(),
                // The native title bar can minimize without a Resized event.
                // Hide directly when the session tray owns the restore path.
                "minimize"
                    if window.label() == "workbench" && crate::instance::enabled("minimize") =>
                {
                    window.hide().or_else(|_| window.minimize())
                }
                "minimize" => window.minimize(),
                "maximize" => window.is_maximized().and_then(|maximized| {
                    if maximized {
                        window.unmaximize()
                    } else {
                        window.maximize()
                    }
                }),
                "close" => window.close(),
                "ready" => {
                    if _diagnostics && matches!(window.is_decorated(), Ok(false)) {
                        eprintln!(
                            "ivoraige desktop: {} integrated window controls ready",
                            window.label()
                        );
                    }
                    Ok(())
                }
                _ => return,
            };
            if _diagnostics && result.is_err() {
                eprintln!("ivoraige desktop: {} window action failed", window.label());
            }
            if action != "close" {
                if let Ok(saved) = last_title.lock() {
                    let _ = window.set_title(&saved);
                }
            }
        }
    })
}
