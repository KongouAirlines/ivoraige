//! Only window intents cross these session-local events. No credentials, paths,
//! host controls or OS process identifiers are carried in window messages.
use std::io;
use std::ptr::null;

type Handle = *mut std::ffi::c_void;
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateEventW(sa: *const u8, manual: i32, initial: i32, name: *const u16) -> Handle;
    fn SetEvent(handle: Handle) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
    fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> Handle;
    fn GetLastError() -> u32;
    fn WaitForSingleObject(handle: Handle, timeout: u32) -> u32;
    fn WaitForMultipleObjects(n: u32, handles: *const Handle, all: i32, timeout: u32) -> u32;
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
    fn create(key: &str, intent: &str) -> io::Result<(Event, bool)> {
        let path = name(key, intent);
        let h = unsafe { CreateEventW(null(), 0, 0, path.as_ptr()) };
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
    let path = name(&key, intent);
    let handle = unsafe { OpenEventW(0x00100000, 0, path.as_ptr()) };
    if handle.is_null() {
        return false;
    }
    let event = Event(handle);
    unsafe { WaitForSingleObject(event.0, 0) == 0 }
}

pub struct Instance(Vec<Event>);
impl Instance {
    pub fn claim(key: &str, settings: bool) -> io::Result<Option<Self>> {
        let (preferences, _) = Event::create(key, "settings")?;
        let (primary, exists) = Event::create(key, "workbench")?;
        if exists {
            let target = if settings { &preferences } else { &primary };
            if unsafe { SetEvent(target.0) } == 0 {
                return Err(io::Error::last_os_error());
            }
            return Ok(None);
        }
        Ok(Some(Self(vec![
            primary,
            preferences,
            Event::create(key, "reveal")?.0,
            Event::create(key, "release")?.0,
        ])))
    }
    pub fn listen(self, dispatch: impl Fn(u32) + Send + 'static) {
        std::thread::spawn(move || {
            let events = self;
            let handles: Vec<_> = events.0.iter().map(|e| e.0).collect();
            loop {
                let index = unsafe {
                    WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, u32::MAX)
                };
                if index >= handles.len() as u32 {
                    break;
                }
                dispatch(index);
            }
        });
    }
}
