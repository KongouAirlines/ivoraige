// SPDX-License-Identifier: MIT
//! Local, presentation-only replies. A ready page has finished the owner
//! handshake and mounted React. A process or a native error dialog is not a page.
use super::{Event, MODIFY, WaitForMultipleObjects};
use std::{
    io::{self, Write},
    sync::atomic::{AtomicBool, AtomicU8, Ordering},
};

const WAITING: u8 = 0;
const PAIRED: u8 = 1;
const FAILED: u8 = 2;
static VIEWS: [AtomicU8; 2] = [AtomicU8::new(WAITING), AtomicU8::new(WAITING)];
static SENT: AtomicBool = AtomicBool::new(false);

fn requested() -> bool {
    std::env::var_os("IVORAIGE_DESKTOP_FEEDBACK").is_some_and(|value| value == "1")
}

pub fn send(status: &'static str) {
    if requested() && !SENT.swap(true, Ordering::AcqRel) {
        // This is a dedicated, short-lived pipe. Never print a URL, error
        // object, authentication material, or user data on it.
        let _ = writeln!(io::stdout().lock(), "{status}");
    }
}

fn events(label: &str) -> (String, String) {
    (format!("shown-{label}"), format!("not-shown-{label}"))
}

pub(super) fn forward(key: &str, settings: bool, target: &Event) -> io::Result<()> {
    if !requested() {
        return target.signal();
    }
    let (shown, failed) = events(if settings { "settings" } else { "workbench" });
    // The intent events can coalesce simultaneous clicks. Manual-reset
    // replies wake all callers waiting for that same view.
    let shown = Event::named(key, &shown, true)?.0;
    let failed = Event::named(key, &failed, true)?.0;
    target.signal()?;
    let handles = [failed.0, shown.0];
    match unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, 25_000) } {
        0 => send("window-failed"),
        1 => send("window-ready"),
        _ => send("window-timeout"),
    }
    Ok(())
}

fn index(label: &str) -> usize {
    usize::from(label == "settings")
}

pub fn reset(label: &str) {
    VIEWS[index(label)].store(WAITING, Ordering::Release);
}

pub fn mounted(label: &str, paired: bool, visible: bool) {
    VIEWS[index(label)].store(if paired { PAIRED } else { FAILED }, Ordering::Release);
    presented(label, visible);
}

pub fn presented(label: &str, visible: bool) {
    let state = VIEWS[index(label)].load(Ordering::Acquire);
    if state == WAITING && visible {
        return; // Opening while the first page loads. Its mount will acknowledge both.
    }
    let success = state == PAIRED && visible;
    let first_settings = std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--settings");
    if (label == "settings") == first_settings {
        send(if success {
            "window-ready"
        } else {
            "window-failed"
        });
    }
    if let Ok(key) = std::env::var("IVORAIGE_DESKTOP_KEY") {
        let (shown, failed) = events(label);
        let intent = if success { shown } else { failed };
        if let Ok(Some(reply)) = Event::open(&key, &intent, MODIFY) {
            let _ = reply.signal();
        }
    }
}
