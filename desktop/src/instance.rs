//! Only window intents cross these session-local events. No credentials, paths,
//! host controls or OS process identifiers are carried in window messages.
#[path = "window_feedback.rs"]
pub mod feedback;
#[path = "maintenance.rs"]
mod maintenance;
use std::error::Error;
use std::ffi::{OsStr, OsString};
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::null;
use std::sync::{Arc, LazyLock, Mutex};

type Handle = *mut std::ffi::c_void;
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateEventW(sa: *const u8, manual: i32, initial: i32, name: *const u16) -> Handle;
    fn SetEvent(handle: Handle) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
    fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> Handle;
    fn GetLastError() -> u32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn QueryFullProcessImageNameW(
        process: Handle,
        flags: u32,
        path: *mut u16,
        size: *mut u32,
    ) -> i32;
    fn WaitForSingleObject(handle: Handle, timeout: u32) -> u32;
    fn WaitForMultipleObjects(n: u32, handles: *const Handle, all: i32, timeout: u32) -> u32;
}

#[link(name = "user32")]
unsafe extern "system" {
    fn FindWindowW(class: *const u16, title: *const u16) -> isize;
    fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    fn SendMessageTimeoutW(
        hwnd: isize,
        msg: u32,
        wp: usize,
        lp: isize,
        flags: u32,
        ms: u32,
        result: *mut usize,
    ) -> isize;
    fn ShowWindow(hwnd: isize, command: i32) -> i32;
}

fn name(key: &str, intent: &str) -> Vec<u16> {
    format!("Local\\ivoraige-{intent}-{key}\0")
        .encode_utf16()
        .collect()
}

struct Event(Handle);
// Owned Windows kernel event handles can be moved to the waiting thread.
unsafe impl Send for Event {}
impl Drop for Event {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
impl Event {
    fn open(key: &str, intent: &str, access: u32) -> io::Result<Option<Self>> {
        let h = unsafe { OpenEventW(access, 0, name(key, intent).as_ptr()) };
        if !h.is_null() {
            return Ok(Some(Event(h)));
        }
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::NotFound {
            return Ok(None);
        }
        Err(error)
    }

    fn exclusive(key: &str, intent: &str) -> io::Result<Self> {
        let (event, exists) = Self::create(key, intent)?;
        if exists {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "Window release pending",
            ));
        }
        Ok(event)
    }

    fn signal(&self) -> io::Result<()> {
        if unsafe { SetEvent(self.0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn create(key: &str, intent: &str) -> io::Result<(Event, bool)> {
        Self::named(key, intent, false)
    }

    fn named(key: &str, intent: &str, manual: bool) -> io::Result<(Event, bool)> {
        let path = name(key, intent);
        let h = unsafe { CreateEventW(null(), i32::from(manual), 0, path.as_ptr()) };
        if h.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok((Event(h), unsafe { GetLastError() } == 183))
    }
}

pub fn enabled(intent: &str) -> bool {
    let Ok(key) = std::env::var("IVORAIGE_DESKTOP_KEY") else {
        return false;
    };
    let Ok(Some(event)) = Event::open(&key, intent, SYNC) else {
        return false;
    };
    unsafe { WaitForSingleObject(event.0, 0) == 0 }
}

const MODIFY: u32 = 2;
const SYNC: u32 = 0x00100000;

// Watch the process handle, not a reusable PID. Reuse the window-intent wait.
static HIDDEN: Mutex<Option<Arc<Tray>>> = Mutex::new(None);
static WATCH_CHANGED: LazyLock<Option<OwnedHandle>> =
    LazyLock::new(|| owned(unsafe { CreateEventW(null(), 0, 0, null()) }));

fn owned(raw: Handle) -> Option<OwnedHandle> {
    // Both OpenProcess and CreateEventW transfer a new handle or return null.
    (!raw.is_null()).then(|| unsafe { OwnedHandle::from_raw_handle(raw) })
}

#[derive(Clone, Copy)]
pub enum Hide {
    Close = 1 << 7,
    Minimize = 1 << 8,
}

struct Tray {
    process: OwnedHandle,
    pid: u32,
    window: isize,
    reason: Hide,
}

fn tray_image(image: &Path, install: Option<&OsStr>) -> bool {
    let Some(install) = install else {
        // Source and preview builds can select a separate tray location.
        return image
            .file_name()
            .is_some_and(|f| f.eq_ignore_ascii_case("ivoraige-tray.exe"));
    };
    // A live tray can have switched to another slot in the same installation.
    let Some(versions) = image.ancestors().nth(5) else {
        return false;
    };
    let path = Path::new(install).join("versions");
    let root = path.to_string_lossy();
    versions
        .as_os_str()
        .eq_ignore_ascii_case(root.strip_prefix(r"\\?\").unwrap_or(&root))
        && image.ends_with("app/dist/tray/ivoraige-tray.exe")
}

impl Tray {
    fn observe(reason: Hide) -> Option<Self> {
        const QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        let key = std::env::var("IVORAIGE_DESKTOP_KEY").ok()?;
        let class: Vec<_> = "ivoraige.Tray\0".encode_utf16().collect();
        let title: Vec<_> = format!("ivoraige-{key}\0").encode_utf16().collect();
        let window = unsafe { FindWindowW(class.as_ptr(), title.as_ptr()) };
        let mut pid = 0;
        if window == 0 || unsafe { GetWindowThreadProcessId(window, &mut pid) } == 0 {
            return None;
        }
        let process = owned(unsafe { OpenProcess(SYNC | QUERY_LIMITED_INFORMATION, 0, pid) })?;
        let mut buf = vec![0; 32768];
        let mut size = buf.len() as u32;
        if unsafe {
            QueryFullProcessImageNameW(process.as_raw_handle(), 0, buf.as_mut_ptr(), &mut size)
        } == 0
        {
            return None;
        }
        let image = OsString::from_wide(&buf[..size as usize]);
        if !tray_image(
            Path::new(&image),
            std::env::var_os("IVORAIGE_INSTALL_ROOT").as_deref(),
        ) {
            return None;
        }
        let tray = Self {
            process,
            pid,
            window,
            reason,
        };
        tray.available().then_some(tray)
    }

    fn available(&self) -> bool {
        const PREFERENCES: u32 = 0x8000 + 7;
        const BLOCK_ABORT_IF_HUNG_ERROR_ON_EXIT: u32 = 0x1 | 0x2 | 0x20;
        const WAIT_TIMEOUT: u32 = 258;
        let mut bits = 0;
        let mut pid = 0;
        unsafe {
            WaitForSingleObject(self.process.as_raw_handle(), 0) == WAIT_TIMEOUT
                && SendMessageTimeoutW(
                    self.window,
                    PREFERENCES,
                    0,
                    1,
                    BLOCK_ABORT_IF_HUNG_ERROR_ON_EXIT,
                    200,
                    &mut bits,
                ) != 0
                && bits & !0x180 == 0
                && bits & self.reason as usize != 0
                && GetWindowThreadProcessId(self.window, &mut pid) != 0
                && pid == self.pid
        }
    }
}

pub fn hidden() -> bool {
    HIDDEN.lock().unwrap().is_some()
}

fn watch(tray: Option<Tray>) -> bool {
    let Some(event) = WATCH_CHANGED.as_ref() else {
        return false;
    };
    *HIDDEN.lock().unwrap() = tray.map(Arc::new);
    unsafe { SetEvent(event.as_raw_handle()) != 0 }
}

// Keep Win32 hide/show paired. Using Tauri hide followed by a native,
// nonactivating show leaves the toolkit's internal visibility flag stale.
pub fn hide<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, reason: Hide) -> bool {
    const SW_HIDE: i32 = 0;
    // Consume a repeated action during explicit quit without minimizing the
    // confirmation prompt or hiding the workbench a second time.
    if hidden() || crate::closing("workbench").lock().unwrap().is_some() {
        return true;
    }
    let (Ok(hwnd), Some(tray)) = (window.hwnd(), Tray::observe(reason)) else {
        return false;
    };
    if !watch(Some(tray)) {
        watch(None);
        return false;
    }
    // The return value reports previous visibility, not success.
    unsafe {
        ShowWindow(hwnd.0 as isize, SW_HIDE);
    }
    true
}

// SW_SHOWMINNOACTIVE itself can queue a minimize event. Do not immediately
// hide again when a user disabled only the close-to-tray preference.
thread_local! { static TASKBAR: std::cell::Cell<bool> = const {std::cell::Cell::new(false)}; }

pub fn resized<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    if !window.is_minimized().unwrap_or(false) {
        TASKBAR.set(false);
    } else if !TASKBAR.get() && enabled("minimize") {
        hide(window, Hide::Minimize);
    }
}

pub fn forget() {
    if hidden() {
        watch(None);
    }
}

pub fn restore<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, passive: bool) {
    const SW_SHOWNOACTIVATE: i32 = 4;
    const SW_SHOWMINNOACTIVE: i32 = 7;
    let Some(tray) = HIDDEN.lock().unwrap().clone() else {
        return;
    };
    // A delayed notification for a prior tray or the other preference must
    // never disturb a newly hidden workbench that still has a restore path.
    if passive && tray.available() {
        return;
    }
    if let Ok(hwnd) = window.hwnd() {
        TASKBAR.set(passive);
        unsafe {
            ShowWindow(
                hwnd.0 as isize,
                if passive {
                    SW_SHOWMINNOACTIVE
                } else {
                    SW_SHOWNOACTIVATE
                },
            );
        }
        forget();
    }
}

// The caller creates both reply events exclusively. Keep these exact handles
// until every participating view has answered, even after a timeout or veto.
pub struct Reply {
    approved: Event,
    cancelled: Event,
    remaining: usize,
}

pub type Batch = Arc<Mutex<Reply>>;

impl Reply {
    pub fn begin(count: usize) -> Option<Batch> {
        let key = std::env::var("IVORAIGE_DESKTOP_KEY").ok()?;
        let reply = Self {
            approved: Event::open(&key, "release-approved", MODIFY).ok()??,
            cancelled: Event::open(&key, "release-cancelled", MODIFY).ok()??,
            remaining: count,
        };
        Some(Arc::new(Mutex::new(reply)))
    }

    pub fn answer(&mut self, ok: bool) {
        if self.remaining == 0 {
            return;
        }
        if !ok {
            self.remaining = 0;
            let _ = self.cancelled.signal();
        } else {
            self.remaining -= 1;
            if self.remaining == 0 {
                let _ = self.approved.signal();
            }
        }
    }
}

// A replacement opener waits for consent from the old UI, never stopping
// either owner. Pair only after the old process has released its window key.
fn reconnect(key: &str, request: Event) -> io::Result<bool> {
    let approved = Event::exclusive(key, "release-approved")?;
    let cancelled = Event::exclusive(key, "release-cancelled")?;
    request.signal()?;
    drop(request);
    let handles = [cancelled.0, approved.0];
    match unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, 30000) } {
        0 => return Ok(false),
        1 => (),
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "No window confirmation",
            ));
        }
    }
    for _ in 0..100 {
        if Event::open(key, "workbench", SYNC)?.is_none() {
            return Ok(true);
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    Err(io::Error::new(
        io::ErrorKind::TimedOut,
        "Previous window still active",
    ))
}

pub struct Instance(Vec<Event>);
impl Instance {
    pub fn claim(key: &str, settings: bool) -> Result<Option<Self>, Box<dyn Error>> {
        loop {
            let (preferences, _) = Event::create(key, "settings")?;
            let (primary, exists) = Event::create(key, "workbench")?;
            if exists {
                // During initial pairing the first launcher still owns discovery.
                // Thereafter verify the generation before revealing its fixed URL.
                if let Some(request) = Event::open(key, "reconnect", MODIFY)? {
                    let line = crate::owner_response(settings, true)?;
                    let generation: Option<String> = serde_json::from_str(&line)?;
                    let same = match generation {
                        Some(id) => Event::open(key, &format!("paired-{id}"), SYNC)?.is_some(),
                        None => false,
                    };
                    if !same {
                        drop(primary);
                        drop(preferences);
                        if !reconnect(key, request)? {
                            feedback::send("window-cancelled");
                            return Ok(None);
                        }
                        continue;
                    }
                }
                let target = if settings { &preferences } else { &primary };
                feedback::forward(key, settings, target)?;
                return Ok(None);
            }
            return Ok(Some(Self(vec![
                primary,
                preferences,
                Event::create(key, "reveal")?.0,
                Event::create(key, "release")?.0,
            ])));
        }
    }

    pub fn listen<R: tauri::Runtime>(
        mut self,
        generation: &str,
        app: tauri::AppHandle<R>,
        dispatch: impl Fn(u32) + Send + 'static,
    ) -> io::Result<()> {
        let key = std::env::var("IVORAIGE_DESKTOP_KEY").expect("claimed desktop key");
        let marker = Event::exclusive(&key, &format!("paired-{generation}"))?;
        self.0.push(Event::exclusive(&key, "reconnect")?);
        std::thread::spawn(move || {
            let _marker = marker;
            let events = self;
            let mut handles: Vec<_> = events.0.iter().map(|e| e.0).collect();
            let first = handles.len() as u32;
            let mut maintenance = maintenance::Requests::new().ok();
            if let Some(requests) = &maintenance {
                handles.extend(requests.handles());
            }
            let mut watching = None;
            while let Some(index) = next_intent(&mut handles, &mut watching, u32::MAX) {
                if index < first {
                    dispatch(index);
                } else if let Some(requests) = &mut maintenance {
                    requests.answer(&app, index == first + 1);
                }
            }
        });
        Ok(())
    }
}

// The same auto-reset change event covers both arming and disarming. Copy
// the owning Arc while waiting so another thread cannot close a watched handle.
fn next_intent(
    handles: &mut Vec<Handle>,
    watching: &mut Option<Arc<Tray>>,
    timeout: u32,
) -> Option<u32> {
    let changed = handles.len() as u32;
    loop {
        if let Some(event) = WATCH_CHANGED.as_ref() {
            handles.push(event.as_raw_handle());
        }
        if let Some(tray) = watching.as_ref() {
            handles.push(tray.process.as_raw_handle());
        }
        let index =
            unsafe { WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, timeout) };
        let failed = index >= handles.len() as u32;
        handles.truncate(changed as usize);
        if failed {
            return None;
        }
        if index < changed {
            return Some(index);
        }
        if index > changed {
            // A dead process stays signalled. Do not spin while the UI is busy.
            *watching = None;
            return Some(2);
        }
        *watching = HIDDEN.lock().unwrap().clone();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_must_belong_to_this_installation_but_can_precede_a_slot_switch() {
        let root = Some(OsStr::new(r"\\?\D:\应用 甲"));
        let image =
            Path::new(r"D:\应用 甲\versions\0.1.0-0123456789ab\app\dist\tray\ivoraige-tray.exe");
        assert!(tray_image(image, root));
        assert!(!tray_image(image, Some(OsStr::new(r"D:\应用 乙"))));
        assert!(!tray_image(
            &image.with_file_name("ivoraige-settings.exe"),
            root
        ));
        let preview = Path::new(r"C:\preview\tools\ivoraige-tray.exe");
        assert!(!tray_image(preview, root));
        assert!(tray_image(preview, None));
    }

    #[test]
    fn hidden_tray_wait_is_one_shot_and_can_be_replaced_or_cancelled() {
        // A manual-reset event stays signalled after the wait like a dead
        // process, without launching a tray, opening a window or using HKCU.
        let signal = || owned(unsafe { CreateEventW(null(), 1, 0, null()) }).unwrap();
        let tray = || Tray {
            process: signal(),
            pid: 0,
            window: 0,
            reason: Hide::Close,
        };
        let ordinary = signal();
        let mut handles = vec![ordinary.as_raw_handle()];
        let mut watching = None;
        let mut next = || next_intent(&mut handles, &mut watching, 0);
        let expired = tray();
        unsafe {
            SetEvent(expired.process.as_raw_handle());
        }
        assert!(watch(Some(expired)));
        assert_eq!(next(), Some(2));
        assert_eq!(next(), None);

        assert!(watch(Some(tray())));
        assert_eq!(next(), None);
        let previous = HIDDEN.lock().unwrap().clone().unwrap();
        assert!(watch(Some(tray())));
        unsafe {
            SetEvent(previous.process.as_raw_handle());
        }
        assert_eq!(next(), None);
        let current = HIDDEN.lock().unwrap().clone().unwrap();
        forget();
        unsafe {
            SetEvent(current.process.as_raw_handle());
        }
        assert_eq!(next(), None);
        unsafe {
            SetEvent(ordinary.as_raw_handle());
        }
        assert_eq!(next(), Some(0));
    }
}
