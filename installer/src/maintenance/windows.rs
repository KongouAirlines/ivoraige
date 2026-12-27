// SPDX-License-Identifier: MIT
//! Only the current installation's UI can consent to a maintenance exit.
//! Keep process handles through the second pass. Never kill an application
//! or send a generic close request that could display a discard prompt.
use super::{
    Failure::Busy,
    Result, files,
    security::{self, Handle, UserSid, wide},
};
use ivoraige_setup::Installation;
use std::{
    ffi::{OsStr, OsString},
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
};
use windows_sys::{
    Win32::{
        Foundation::{
            ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, GetLastError, INVALID_HANDLE_VALUE,
            WAIT_OBJECT_0, WAIT_TIMEOUT,
        },
        Security::{EqualSid, GetTokenInformation, TOKEN_QUERY, TokenSessionId},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
                TH32CS_SNAPPROCESS,
            },
            Threading::{
                EVENT_MODIFY_STATE, OpenEventW, OpenProcess, OpenProcessToken,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, QueryFullProcessImageNameW,
                ResetEvent, SYNCHRONIZATION_SYNCHRONIZE, SetEvent, WaitForMultipleObjects,
                WaitForSingleObject,
            },
        },
        UI::WindowsAndMessaging::{
            FindWindowExW, GetWindowThreadProcessId, SMTO_ABORTIFHUNG, SMTO_BLOCK,
            SendMessageTimeoutW, WM_APP,
        },
    },
    core::w,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Role {
    Desktop,
    Tray,
    Settings,
    Host,
}

const IMAGES: [(&str, Role); 4] = [
    ("app/dist/native/ivoraige-desktop.exe", Role::Desktop),
    ("app/dist/tray/ivoraige-tray.exe", Role::Tray),
    ("app/dist/tray/ivoraige-settings.exe", Role::Settings),
    ("runtime/node.exe", Role::Host),
];

struct Client {
    pid: u32,
    process: Handle,
    role: Role,
}

pub(super) struct Windows {
    version: PathBuf,
    clients: Vec<Client>,
    pub(super) host: bool,
}

fn session(token: &Handle) -> Result<u32> {
    let mut id = 0u32;
    let mut size = 0;
    if unsafe { GetTokenInformation(token.0, TokenSessionId, (&raw mut id).cast(), 4, &mut size) }
        == 0
    {
        return Err(Busy);
    }
    Ok(id)
}

fn belongs(version: &Path, image: &Path) -> Option<Role> {
    IMAGES.into_iter().find_map(|(file, role)| {
        let expected = version.join(file).to_str()?.replace('/', r"\");
        let expected = expected.strip_prefix(r"\\?\").unwrap_or(&expected);
        image
            .as_os_str()
            .eq_ignore_ascii_case(expected)
            .then_some(role)
    })
}

fn occupied(path: &Path) -> Result<bool> {
    Ok(files::real(path, false)? && files::available(path).is_err())
}

fn candidate(
    entry: &PROCESSENTRY32W,
    version: &Path,
    user: &UserSid,
    logon: u32,
    host: bool,
) -> Result<Option<Client>> {
    let name = OsString::from_wide(
        &entry.szExeFile[..entry.szExeFile.iter().position(|c| *c == 0).ok_or(Busy)?],
    );
    // A name is only a prefilter. Never target a portable copy, another
    // scope, an old slot or an unrelated Node process.
    let Some((file, _)) = IMAGES.into_iter().find(|(path, role)| {
        (*role != Role::Host || host)
            && Path::new(path)
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case(&name))
    }) else {
        return Ok(None);
    };
    let pid = entry.th32ProcessID;
    let raw = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    };
    if raw.is_null() {
        return if unsafe { GetLastError() } == ERROR_INVALID_PARAMETER
            || !occupied(&version.join(file))?
        {
            Ok(None)
        } else {
            Err(Busy)
        };
    }
    let process = Handle(raw);
    let mut path = vec![0; 32768];
    let mut length = path.len() as u32;
    if unsafe { QueryFullProcessImageNameW(raw, 0, path.as_mut_ptr(), &mut length) } == 0 {
        return Err(Busy);
    }
    let image = PathBuf::from(OsString::from_wide(&path[..length as usize]));
    let Some(role) = belongs(version, &image) else {
        return Ok(None);
    };
    // The standalone settings editor does not have a silent draft guard.
    if role == Role::Settings {
        return Err(Busy);
    }
    let mut token = null_mut();
    if unsafe { OpenProcessToken(raw, TOKEN_QUERY, &mut token) } == 0 {
        return Err(Busy);
    }
    let token = Handle(token);
    let owner = UserSid::read(&token).map_err(|_| Busy)?;
    if session(&token)? != logon || unsafe { EqualSid(user.as_ptr(), owner.as_ptr()) } == 0 {
        return Err(Busy);
    }
    Ok(Some(Client { pid, process, role }))
}

fn scan(version: PathBuf) -> Result<Windows> {
    let host = occupied(&version.join("runtime/node.exe"))?;
    let mut host_seen = false;
    let token = security::token(TOKEN_QUERY).map_err(|_| Busy)?;
    let user = UserSid::read(&token).map_err(|_| Busy)?;
    let logon = session(&token)?;
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(Busy);
    }
    let snapshot = Handle(snapshot);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut clients = Vec::new();
    let mut more = unsafe { Process32FirstW(snapshot.0, &mut entry) };
    while more != 0 {
        if let Some(client) = candidate(&entry, &version, &user, logon, host)? {
            if client.role == Role::Host {
                // Never signal or wait on Node. The owner negotiates host exit.
                host_seen = true;
            } else {
                clients.push(client);
            }
        }
        more = unsafe { Process32NextW(snapshot.0, &mut entry) };
    }
    if unsafe { GetLastError() } != ERROR_NO_MORE_FILES || host != host_seen {
        return Err(Busy);
    }
    // Do not remove the restore path of a hidden desktop that may still veto.
    clients.sort_by_key(|c| c.role);
    Ok(Windows {
        version,
        clients,
        host,
    })
}

impl Client {
    fn ask(&self, close: bool) -> Result {
        if unsafe { WaitForSingleObject(self.process.0, 0) } != WAIT_TIMEOUT {
            return Err(Busy);
        }
        match self.role {
            Role::Desktop => self.desktop(close)?,
            Role::Tray => self.tray(close)?,
            _ => return Err(Busy),
        }
        if close && unsafe { WaitForSingleObject(self.process.0, 4000) } != WAIT_OBJECT_0 {
            return Err(Busy);
        }
        Ok(())
    }

    fn tray(&self, close: bool) -> Result {
        let mut window = null_mut();
        loop {
            window = unsafe { FindWindowExW(null_mut(), window, w!("ivoraige.Tray"), null()) };
            if window.is_null() {
                return Err(Busy);
            }
            let mut pid = 0;
            unsafe { GetWindowThreadProcessId(window, &mut pid) };
            if pid != self.pid {
                continue;
            }
            let mut reply = 0;
            let sent = unsafe {
                SendMessageTimeoutW(
                    window,
                    WM_APP + 13,
                    pid as usize,
                    close as isize,
                    SMTO_BLOCK | SMTO_ABORTIFHUNG,
                    1000,
                    &mut reply,
                )
            };
            return if sent != 0 && reply == 0x6976 {
                Ok(())
            } else {
                Err(Busy)
            };
        }
    }

    fn desktop(&self, close: bool) -> Result {
        // The desktop owns the session-local events so an elevated worker
        // never asks a standard process to write to a high-integrity object.
        let event = |intent: &str| {
            let name = format!(r"Local\ivoraige-maintenance-{intent}-{}", self.pid);
            let raw = unsafe {
                OpenEventW(
                    EVENT_MODIFY_STATE | SYNCHRONIZATION_SYNCHRONIZE,
                    0,
                    wide(OsStr::new(&name)).as_ptr(),
                )
            };
            if raw.is_null() {
                Err(Busy)
            } else {
                Ok(Handle(raw))
            }
        };
        let request = event(if close { "close" } else { "check" })?;
        let approved = event("ready")?;
        let denied = event("busy")?;
        let handles = [denied.0, approved.0, self.process.0];
        unsafe {
            if ResetEvent(denied.0) == 0 || ResetEvent(approved.0) == 0 || SetEvent(request.0) == 0
            {
                return Err(Busy);
            }
            let answer = WaitForMultipleObjects(3, handles.as_ptr(), 0, 3500);
            ResetEvent(request.0);
            if answer != WAIT_OBJECT_0 + 1 && !(close && answer == WAIT_OBJECT_0 + 2) {
                return Err(Busy);
            }
        }
        Ok(())
    }
}

pub(super) fn inspect(install: &Installation) -> Result<Windows> {
    let version = install.root.join("versions").join(&install.state.active.id);
    let windows = scan(version)?;
    for client in &windows.clients {
        client.ask(false)?;
    }
    Ok(windows)
}

impl Windows {
    pub(super) fn close(self) -> Result {
        let current = scan(self.version)?;
        if current.host && !self.host {
            return Err(Busy);
        }
        for client in &current.clients {
            if !self.clients.iter().any(|old| {
                old.pid == client.pid
                    && old.role == client.role
                    && unsafe { WaitForSingleObject(old.process.0, 0) } == WAIT_TIMEOUT
            }) {
                return Err(Busy);
            }
            client.ask(false)?;
        }
        for client in current.clients {
            client.ask(true)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ui_and_host_must_be_inside_the_exact_slot() {
        let root = Path::new(r"\\?\D:\My 应用\versions\0.1.0-0123456789ab");
        for (file, role) in IMAGES {
            let image = Path::new(r"d:\my 应用\versions\0.1.0-0123456789ab").join(file);
            let image = image.to_string_lossy().replace('/', r"\");
            assert_eq!(belongs(root, Path::new(&image)), Some(role));
            for other in ["其他", "0.1.0-0123456789ac"] {
                assert_eq!(
                    belongs(root, Path::new(&image.replace("0.1.0-0123456789ab", other))),
                    None
                );
            }
            assert_eq!(
                belongs(root, Path::new(&image.replace("my 应用", "other"))),
                None
            );
        }
        assert_eq!(
            belongs(root, Path::new(r"C:\Program Files\nodejs\node.exe")),
            None
        );
    }

    #[test]
    fn absent_free_and_locked_node_are_distinct_from_a_known_host() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = tempfile::tempdir().unwrap();
        let node = root.path().join("node.exe");
        assert_eq!(occupied(&node), Ok(false));
        std::fs::write(&node, b"fixture").unwrap();
        assert_eq!(occupied(&node), Ok(false));
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&node)
            .unwrap();
        assert_eq!(occupied(&node), Ok(true));
        drop(lock);
        assert_eq!(occupied(&node), Ok(false));
    }

    #[test]
    fn desktop_requests_must_get_a_fresh_reply() {
        use windows_sys::Win32::{
            Foundation::ERROR_ALREADY_EXISTS, System::Threading::CreateEventW,
        };
        let pid = std::process::id();
        let event = |intent: &str, stale| {
            let name = format!(r"Local\ivoraige-maintenance-{intent}-{pid}");
            let handle =
                unsafe { CreateEventW(null(), 0, stale, wide(OsStr::new(&name)).as_ptr()) };
            assert!(!handle.is_null());
            assert_ne!(unsafe { GetLastError() }, ERROR_ALREADY_EXISTS);
            Handle(handle)
        };
        // Only this test's own events are touched. Simulate a live process
        // with a nonsignalled handle and a stale approval from a prior check.
        let client = Client {
            pid,
            process: event("mock", 0),
            role: Role::Desktop,
        };
        let check = event("check", 0);
        let close = event("close", 0);
        let yes = event("ready", 1);
        let no = event("busy", 0);
        let steps = [
            (check.0 as usize, no.0 as usize),
            (check.0 as usize, yes.0 as usize),
            (close.0 as usize, no.0 as usize),
        ];
        let peer = std::thread::spawn(move || {
            for (request, answer) in steps {
                assert_eq!(
                    unsafe { WaitForSingleObject(request as _, 2000) },
                    WAIT_OBJECT_0
                );
                assert_ne!(unsafe { SetEvent(answer as _) }, 0);
            }
        });
        assert_eq!(client.desktop(false), Err(Busy));
        assert_eq!(client.desktop(false), Ok(()));
        assert_eq!(client.desktop(true), Err(Busy));
        peer.join().unwrap();
    }
}
