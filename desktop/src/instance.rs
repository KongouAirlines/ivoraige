//! Only window intents cross these session-local events. No credentials, paths,
//! host controls or OS process identifiers are carried in window messages.
use std::error::Error;
use std::io;
use std::ptr::null;
use std::sync::{Arc, Mutex};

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
    let Ok(Some(event)) = Event::open(&key, intent, SYNC) else {
        return false;
    };
    unsafe { WaitForSingleObject(event.0, 0) == 0 }
}

const MODIFY: u32 = 2;
const SYNC: u32 = 0x00100000;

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
                            return Ok(None);
                        }
                        continue;
                    }
                }
                let target = if settings { &preferences } else { &primary };
                target.signal()?;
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

    pub fn listen(
        mut self,
        generation: &str,
        dispatch: impl Fn(u32) + Send + 'static,
    ) -> io::Result<()> {
        let key = std::env::var("IVORAIGE_DESKTOP_KEY").expect("claimed desktop key");
        let marker = Event::exclusive(&key, &format!("paired-{generation}"))?;
        self.0.push(Event::exclusive(&key, "reconnect")?);
        std::thread::spawn(move || {
            let _marker = marker;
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
        Ok(())
    }
}
