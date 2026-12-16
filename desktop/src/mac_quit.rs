use crate::quit_flow::{Quit, StopResult, complete_quit};
use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSModalResponse, NSWindow};
use objc2_foundation::NSString;
use serde::Deserialize;
use std::{
    env, io,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Manager, Runtime, WebviewWindow,
    menu::{Menu, MenuItem},
};

pub const MENU_ID: &str = "ivoraige-quit";
static ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn active() -> bool {
    ACTIVE.load(Ordering::Acquire)
}

pub fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    // The pinned Tauri menu ends its first (application) submenu with Cocoa's
    // predefined Quit, which calls terminate: directly. Own that accelerator
    // while retaining the standard Edit, Window, Services and Hide items.
    let menu = Menu::default(app)?;
    let items = menu.items()?;
    let app_menu = items
        .first()
        .and_then(|item| item.as_submenu())
        .ok_or_else(|| io::Error::other("Missing macOS application menu"))?;
    let items = app_menu.items()?;
    let quit = items
        .last()
        .and_then(|item| item.as_predefined_menuitem())
        .ok_or_else(|| io::Error::other("Missing macOS Quit menu item"))?;
    let label = quit.text()?;
    app_menu.remove_at(items.len() - 1)?;
    app_menu.append(&MenuItem::with_id(
        app,
        MENU_ID,
        label,
        true,
        Some("Cmd+Q"),
    )?)?;
    Ok(menu)
}

type Text = (&'static str, &'static str);
const KEEP: Text = ("Keep Windows Open", "保留窗口");
const DESKTOP: Text = ("Quit Desktop Only", "仅退出桌面");
const STOP: Text = ("Stop Host and Quit", "停止后台并退出");
const RETRY: Text = ("Retry Stop", "重试停止");
const DISCARD: Text = ("Discard Changes and Close", "放弃修改并关窗");

fn localized(text: Text, zh: bool) -> &'static str {
    if zh { text.1 } else { text.0 }
}

// A sheet is independent of the owner's HTTP connection. AppKit presents it
// on the main thread and returns the choice to the worker off that thread.
fn choose<R: Runtime>(
    window: &WebviewWindow<R>,
    zh: bool,
    title: Text,
    detail: Text,
    choices: &'static [Text],
) -> usize {
    let (send, receive) = mpsc::channel();
    let parent = window.clone();
    let dispatched = window.run_on_main_thread(move || {
        let (Some(main), Ok(native)) = (MainThreadMarker::new(), parent.ns_window()) else {
            return;
        };
        // SAFETY: Tauri supplies the NSWindow pointer of the still-owned parent.
        // It is read and used to attach the sheet only on the AppKit thread.
        let Some(native) = (unsafe { native.cast::<NSWindow>().as_ref() }) else {
            return;
        };
        crate::reveal(&parent);
        let alert = NSAlert::new(main);
        alert.setMessageText(&NSString::from_str(localized(title, zh)));
        alert.setInformativeText(&NSString::from_str(localized(detail, zh)));
        for (index, choice) in choices.iter().enumerate() {
            let button = alert.addButtonWithTitle(&NSString::from_str(localized(*choice, zh)));
            if index == 0 {
                button.setKeyEquivalent(&NSString::from_str("\u{1b}"));
            }
        }
        let sheet = alert.clone();
        let completion = RcBlock::new(move |response: NSModalResponse| {
            // Keep the alert alive until AppKit dismisses the sheet.
            let _ = &sheet;
            let index = (response - NSAlertFirstButtonReturn) as usize;
            let _ = send.send(if index < choices.len() { index } else { 0 });
        });
        alert.beginSheetModalForWindow_completionHandler(native, Some(&completion));
    });
    if dispatched.is_err() {
        return 0;
    }
    receive.recv().unwrap_or(0)
}

#[derive(Deserialize)]
struct View {
    zh: bool,
    busy: bool,
    dirty: bool,
}

fn editor_state<R: Runtime>(window: &WebviewWindow<R>, freeze: bool) -> Option<View> {
    let (send, receive) = mpsc::channel();
    let script =
        include_str!("quit-editor.js").replace("FREEZE", if freeze { "true" } else { "false" });
    window
        .eval_with_callback(&script, move |json| {
            let _ = send.send(serde_json::from_str::<View>(&json).ok());
        })
        .ok()?;
    receive.recv_timeout(Duration::from_secs(3)).ok().flatten()
}

fn check_editors<R: Runtime>(
    app: &AppHandle<R>,
    front: &WebviewWindow<R>,
    zh: bool,
    freeze: bool,
) -> Option<bool> {
    let mut dirty = false;
    for window in app.webview_windows().values() {
        if let Some(state) = editor_state(window, freeze) {
            if !state.busy {
                dirty |= state.dirty;
                continue;
            }
            choose(
                front,
                zh,
                ("Saving changes", "正在保存修改"),
                (
                    "Try quitting again when saving finishes.",
                    "请等保存完成后重试退出。",
                ),
                &[KEEP],
            );
            return None;
        }
        choose(
            front,
            zh,
            ("Could not check an open window", "无法检查已打开的窗口"),
            (
                "Wait for the workbench to respond, then try quitting again.",
                "请等工作台恢复响应后重试退出。",
            ),
            &[KEEP],
        );
        return None;
    }
    Some(dirty)
}

fn stop_host(generation: &str, settings: bool) -> StopResult {
    let Ok(mut helper) =
        Command::new(env::var_os("IVORAIGE_DESKTOP_NODE").unwrap_or("node".into()))
            .arg(crate::app_root().join("scripts").join("desktop-stop.mjs"))
            .arg(generation)
            .args(env::args_os().skip(if settings { 2 } else { 1 }))
            .env("IVORAIGE_DESKTOP_STOP_RESULT", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
    else {
        return StopResult::Unknown;
    };
    // The helper's host request has a 20-second observation deadline. Bound
    // the worker too, including time spent resolving the selected directory.
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        match helper.try_wait() {
            Ok(Some(status)) => return StopResult::from_code(status.code()),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
            _ => {
                // Only the private helper is ours to terminate. The host
                // may still be finishing the request, so its outcome is unknown.
                let _ = helper.kill();
                let _ = helper.wait();
                return StopResult::Unknown;
            }
        }
    }
}

struct Attempt;

impl Drop for Attempt {
    fn drop(&mut self) {
        ACTIVE.store(false, Ordering::Release);
    }
}

pub fn start<R: Runtime>(app: &AppHandle<R>, generation: &str, settings: bool) {
    if ACTIVE.swap(true, Ordering::AcqRel) {
        return;
    }
    let attempt = Attempt;
    let app = app.clone();
    let generation = generation.to_owned();
    if let Err(error) = thread::Builder::new().name("ivoraige-quit".into()).spawn(move || {
        let windows = app.webview_windows();
        let Some(front) = windows
            .values()
            .find(|window| window.is_focused().unwrap_or(false))
            .or_else(|| windows.get("workbench"))
            .or_else(|| windows.get("settings"))
        else {
            return;
        };
        let zh = editor_state(front, false).is_some_and(|state| state.zh);
        if windows
            .values()
            .any(|window| crate::closing(window.label()).lock().unwrap().is_some())
        {
            return;
        }
        let Some(dirty) = check_editors(&app, front, zh, false) else {
            return;
        };
        let choice = if env::var_os("IVORAIGE_QUIT_DESKTOP_ONLY").is_some() {
            Quit::DesktopOnly
        } else {
            let detail = if dirty {
                (
                    "Stopping the host affects running tasks and other clients. Your unsaved edits stay open until you confirm closing the windows.",
                    "停止后台会影响运行中的任务和其他入口。未经确认关窗，未保存的编辑将留在原窗口。",
                )
            } else {
                (
                    "Stopping the host affects running tasks and other clients.",
                    "停止后台会影响运行中的任务和其他入口。",
                )
            };
            match choose(
                front,
                zh,
                ("Quit ivoraige?", "退出 ivoraige？"),
                detail,
                &[KEEP, STOP, DESKTOP],
            ) {
                1 => Quit::StopHost,
                2 => Quit::DesktopOnly,
                _ => Quit::KeepOpen,
            }
        };
        let mut frozen = false;
        let exiting = complete_quit(
            choice,
            || check_editors(&app, front, zh, false).map(|_| stop_host(&generation, settings)),
            |result| {
                let choices: &[Text] = if result.can_retry() {
                    &[KEEP, DESKTOP, RETRY]
                } else {
                    &[KEEP, DESKTOP]
                };
                match choose(
                    front,
                    zh,
                    ("Host shutdown not confirmed", "未确认后台停止"),
                    result.reason(),
                    choices,
                ) {
                    1 => Quit::DesktopOnly,
                    2 => Quit::StopHost,
                    _ => Quit::KeepOpen,
                }
            },
            || {
                // Freeze each editor in the same WebKit evaluation that reads it.
                // Another window may take seconds to answer. Keep the first one
                // guarded through the discard sheet and the queued native exit.
                frozen = true;
                match check_editors(&app, front, zh, true) {
                    Some(false) => true,
                    Some(true) => {
                        choose(
                            front,
                            zh,
                            ("Close all desktop windows?", "关闭全部桌面窗口？"),
                            ("Some changes have not been saved.", "仍有未保存的修改。"),
                            &[KEEP, DISCARD],
                        ) == 1
                            && check_editors(&app, front, zh, true).is_some()
                    }
                    None => false,
                }
            },
        );
        if exiting {
            app.exit(0);
            // The exit event is queued. Keep the quit gate closed until it runs.
            std::mem::forget(attempt);
        } else if frozen {
            for window in windows.values() {
                let _ = window.eval("window.dispatchEvent(new Event('ivoraige:resume-editing'))");
            }
        }
    }) {
        eprintln!("ivoraige desktop: cannot begin quit: {error}");
    }
}
