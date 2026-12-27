// SPDX-License-Identifier: MIT
//! Session-local veto protocol for planned maintenance. Reuse the window
//! intent thread. No window is revealed or asked to discard changes.
use super::{Event, Handle, WaitForSingleObject};
use std::{
    io,
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Runtime};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn ResetEvent(event: Handle) -> i32;
}

pub(super) struct Requests {
    check: Event,
    close: Event,
    ready: Event,
    busy: Event,
    checked: Option<Instant>,
}

impl Requests {
    pub(super) fn new() -> io::Result<Self> {
        let key = std::process::id().to_string();
        let request = |name| -> io::Result<Event> {
            let (event, exists) = Event::named(&key, name, true)?;
            if exists {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            Ok(event)
        };
        Ok(Self {
            check: request("maintenance-check")?,
            close: request("maintenance-close")?,
            ready: Event::exclusive(&key, "maintenance-ready")?,
            busy: Event::exclusive(&key, "maintenance-busy")?,
            checked: None,
        })
    }

    pub(super) fn handles(&self) -> [Handle; 2] {
        [self.check.0, self.close.0]
    }

    pub(super) fn answer<R: Runtime>(&mut self, app: &AppHandle<R>, close: bool) {
        let request = if close { &self.close } else { &self.check };
        let checked = self.checked.take();
        let allowed = (!close || checked.is_some_and(|t| t.elapsed() < Duration::from_secs(15)))
            && consult(app, request, close);
        unsafe {
            ResetEvent(request.0);
        }
        if allowed && !close {
            self.checked = Some(Instant::now());
        }
        let _ = if allowed { &self.ready } else { &self.busy }.signal();
    }
}

// Input is blocked only during the final recheck. A veto, a missing callback
// or an expired request must leave every editor available with its draft.
struct Paused<R: Runtime>(Vec<tauri::WebviewWindow<R>>);
impl<R: Runtime> Drop for Paused<R> {
    fn drop(&mut self) {
        for view in &self.0 {
            let _ = view.set_enabled(true);
        }
    }
}

fn consult<R: Runtime>(app: &AppHandle<R>, request: &Event, close: bool) -> bool {
    let start = Instant::now();
    let views = app.webview_windows();
    let mut paused = Paused(Vec::new());
    let (send, receive) = mpsc::channel();
    for (label, view) in &views {
        if !matches!(label.as_str(), "workbench" | "settings")
            || crate::closing(label).lock().unwrap().is_some()
            || !view.is_enabled().unwrap_or(false)
        {
            return false;
        }
        if close {
            if view.set_enabled(false).is_err() {
                return false;
            }
            paused.0.push(view.clone());
        }
        let reply = send.clone();
        if view
            .eval_with_callback(include_str!("maintenance.js"), move |value| {
                let _ = reply.send(value == "true");
            })
            .is_err()
        {
            return false;
        }
    }
    drop(send);
    for _ in 0..views.len() {
        let deadline = Duration::from_secs(2).saturating_sub(start.elapsed());
        if receive.recv_timeout(deadline) != Ok(true) {
            return false;
        }
    }
    let current = app.webview_windows();
    if views.is_empty()
        || views.len() != current.len()
        || views.iter().any(|(label, view)| {
            let Ok(hwnd) = view.hwnd() else {
                return true;
            };
            current.get(label).and_then(|v| v.hwnd().ok()) != Some(hwnd)
                || crate::closing(label).lock().unwrap().is_some()
        })
        || start.elapsed() >= Duration::from_secs(2)
        || unsafe { WaitForSingleObject(request.0, 0) } != 0
    {
        return false;
    }
    if close {
        for view in views.values() {
            if view.destroy().is_err() {
                return false;
            }
        }
        paused.0.clear();
    }
    true
}
