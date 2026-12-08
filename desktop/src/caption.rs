use std::{ffi::c_void, mem::size_of};
use tauri::{Runtime, WebviewWindowBuilder};

const CAPTION_COLOR: u32 = 35;
const TEXT_COLOR: u32 = 36;
const SYSTEM_COLOR: u32 = u32::MAX;

#[link(name = "dwmapi")]
unsafe extern "system" {
    fn DwmSetWindowAttribute(hwnd: *mut c_void, attribute: u32, value: *const u32, size: u32) -> i32;
}

const fn rgb(r: u32, g: u32, b: u32) -> u32 {
    r | g << 8 | b << 16
}

pub fn configure<'a, R: Runtime, M: tauri::Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    origin: &str,
    title: &'static str,
    diagnostics: bool,
) -> WebviewWindowBuilder<'a, R, M> {
    let scope = serde_json::to_string(origin).expect("A URL origin is serializable");
    let script = format!("(() => {{ const ownerOrigin = {scope}; {} }})();", include_str!("caption.js"));
    builder.initialization_script(script).on_document_title_changed(move |window, signal| {
        // Palette pairs mirror the app's day/night background and text tokens.
        let (label, caption, text) = match signal.as_str() {
            "ivoraige:caption:day" => ("day", rgb(248, 250, 247), rgb(33, 52, 44)),
            "ivoraige:caption:night" => ("night", rgb(32, 41, 35), rgb(233, 238, 228)),
            "ivoraige:caption:system" => ("system", SYSTEM_COLOR, SYSTEM_COLOR),
            _ => return,
        };
        // No arbitrary colors or native operations from the page. On older Windows,
        // the unsupported attributes leave the original system caption intact.
        if let Ok(handle) = window.hwnd() {
            let set = |attribute, value: &u32| unsafe {
                DwmSetWindowAttribute(handle.0 as *mut c_void, attribute, value, size_of::<u32>() as u32) >= 0
            };
            if set(CAPTION_COLOR, &caption) && set(TEXT_COLOR, &text) {
                if diagnostics {
                    eprintln!("ivoraige desktop: {} caption uses {label}", window.label());
                }
            } else {
                // Do not leave non-matching foreground and background if only one applies.
                set(CAPTION_COLOR, &SYSTEM_COLOR);
                set(TEXT_COLOR, &SYSTEM_COLOR);
            }
        }
        let _ = window.set_title(title);
    })
}
