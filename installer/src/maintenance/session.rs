// SPDX-License-Identifier: MIT
//! Inno normally invokes the completion action as the original user. When
//! setup itself came from an elevated shell, filter administrative access
//! and use medium integrity unless Explorer requires its own integrity level.
use super::{
    Failure, GUI, Result,
    security::{self, Handle, wide},
};
use std::{
    env,
    ffi::OsStr,
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::{
    Win32::{
        Foundation::{
            ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, GENERIC_ALL, GetLastError, HANDLE,
            HANDLE_FLAG_INHERIT, SetHandleInformation, WAIT_OBJECT_0,
        },
        Security::{
            ACL, ACL_REVISION, AddAccessAllowedAce, CreateRestrictedToken, DISABLE_MAX_PRIVILEGE,
            GetLengthSid, GetTokenInformation, InitializeAcl, SID_AND_ATTRIBUTES,
            SetTokenInformation, TOKEN_ADJUST_DEFAULT, TOKEN_ASSIGN_PRIMARY, TOKEN_DEFAULT_DACL,
            TOKEN_DUPLICATE, TOKEN_ELEVATION, TOKEN_ELEVATION_TYPE, TOKEN_MANDATORY_LABEL,
            TOKEN_QUERY, TOKEN_STATISTICS, TokenDefaultDacl, TokenElevation, TokenElevationType,
            TokenElevationTypeDefault, TokenIntegrityLevel, TokenStatistics,
        },
        System::{
            SystemServices::SE_GROUP_INTEGRITY,
            Threading::{
                CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT, CreateProcessAsUserW, CreateProcessW,
                GetExitCodeProcess, OpenProcess, OpenProcessToken, PROCESS_INFORMATION,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, STARTF_USESTDHANDLES,
                STARTUPINFOW, WaitForSingleObject,
            },
        },
        UI::WindowsAndMessaging::{
            GetShellWindow, GetWindowThreadProcessId, IDRETRY, MB_ICONWARNING, MB_RETRYCANCEL,
            MessageBoxW,
        },
    },
    core::w,
};

// An elevated token can default to Administrators + SYSTEM. After the
// admin group becomes deny-only, that ACL stops the user's own console host
// opening its objects (STATUS_DLL_INIT_FAILED). Change the filtered token
// only, not the caller, directory, window station or shared desktop.
fn user_defaults(child: &Handle) -> Result {
    let user = security::UserSid::read(child)?;
    let system = security::sid(w!("S-1-5-18"))?;
    let mut space = [0u32; 64];
    let acl = space.as_mut_ptr().cast::<ACL>();
    let defaults = TOKEN_DEFAULT_DACL { DefaultDacl: acl };
    unsafe {
        if InitializeAcl(acl, size_of_val(&space) as u32, ACL_REVISION) == 0
            || AddAccessAllowedAce(acl, ACL_REVISION, GENERIC_ALL, user.as_ptr()) == 0
            || AddAccessAllowedAce(acl, ACL_REVISION, GENERIC_ALL, system.0) == 0
            || SetTokenInformation(
                child.0,
                TokenDefaultDacl,
                (&raw const defaults).cast(),
                size_of_val(&defaults) as u32,
            ) == 0
        {
            return Err(Failure::Session);
        }
    }
    Ok(())
}

// With no split token, the interactive shell itself can run at high
// integrity. Explorer rejects tray registration across that boundary. Only
// preserve the caller's integrity for a graphical start in that exact logon.
// The administrator SID and privileges are still filtered in either case.
fn unsplit_logon(token: &Handle) -> Option<(u32, i32)> {
    let mut kind: TOKEN_ELEVATION_TYPE = 0;
    let mut elevated = TOKEN_ELEVATION::default();
    let mut info = TOKEN_STATISTICS::default();
    let mut bytes = 0;
    unsafe {
        if GetTokenInformation(
            token.0,
            TokenElevationType,
            (&raw mut kind).cast(),
            size_of_val(&kind) as u32,
            &mut bytes,
        ) == 0
            || kind != TokenElevationTypeDefault
            || GetTokenInformation(
                token.0,
                TokenElevation,
                (&raw mut elevated).cast(),
                size_of_val(&elevated) as u32,
                &mut bytes,
            ) == 0
            || elevated.TokenIsElevated == 0
            || GetTokenInformation(
                token.0,
                TokenStatistics,
                (&raw mut info).cast(),
                size_of_val(&info) as u32,
                &mut bytes,
            ) == 0
        {
            return None;
        }
    }
    Some((
        info.AuthenticationId.LowPart,
        info.AuthenticationId.HighPart,
    ))
}

fn same_elevated_shell(token: &Handle) -> bool {
    let Some(logon) = unsplit_logon(token) else {
        return false;
    };
    unsafe {
        let mut pid = 0;
        if GetWindowThreadProcessId(GetShellWindow(), &mut pid) == 0 || pid == 0 {
            return false;
        }
        let process = Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid));
        let mut shell = null_mut();
        if process.0.is_null() || OpenProcessToken(process.0, TOKEN_QUERY, &mut shell) == 0 {
            return false;
        }
        unsplit_logon(&Handle(shell)) == Some(logon)
    }
}

fn restricted(graphical: bool) -> Result<Option<Handle>> {
    let token = security::token(TOKEN_QUERY)?;
    let mut elevated = TOKEN_ELEVATION::default();
    let mut bytes = 0;
    unsafe {
        if GetTokenInformation(
            token.0,
            TokenElevation,
            (&raw mut elevated).cast(),
            size_of_val(&elevated) as u32,
            &mut bytes,
        ) == 0
        {
            return Err(Failure::Session);
        }
        if elevated.TokenIsElevated == 0 {
            return Ok(None);
        }
        // CreateRestrictedToken preserves the handle's access mask. The
        // filtered child needs its integrity level set before process creation.
        let token = security::token(
            TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ADJUST_DEFAULT | TOKEN_ASSIGN_PRIMARY,
        )?;
        let admins = security::sid(w!("S-1-5-32-544"))?;
        let deny = SID_AND_ATTRIBUTES {
            Sid: admins.0,
            Attributes: 0,
        };
        let mut child = null_mut();
        if CreateRestrictedToken(
            token.0,
            DISABLE_MAX_PRIVILEGE,
            1,
            &deny,
            0,
            null(),
            0,
            null(),
            &mut child,
        ) == 0
        {
            return Err(Failure::Session);
        }
        let child = Handle(child);
        if graphical && same_elevated_shell(&token) {
            user_defaults(&child)?;
            return Ok(Some(child));
        }
        let medium = security::sid(w!("S-1-16-8192"))?;
        let label = TOKEN_MANDATORY_LABEL {
            Label: SID_AND_ATTRIBUTES {
                Sid: medium.0,
                Attributes: SE_GROUP_INTEGRITY as u32,
            },
        };
        if SetTokenInformation(
            child.0,
            TokenIntegrityLevel,
            (&raw const label).cast(),
            size_of_val(&label) as u32 + GetLengthSid(medium.0),
        ) == 0
        {
            return Err(Failure::Session);
        }
        user_defaults(&child)?;
        Ok(Some(child))
    }
}

pub fn after_setup(pid: u32) -> Result {
    // The finished page is already hidden. The setup process can finish
    // before OpenProcess, or the original user's token may lack access to it.
    let setup = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if setup.is_null() {
        return match unsafe { GetLastError() } {
            ERROR_INVALID_PARAMETER | ERROR_ACCESS_DENIED => Ok(()),
            _ => Err(Failure::Session),
        };
    }
    let handle = Handle(setup);
    if unsafe { WaitForSingleObject(handle.0, 30000) } != WAIT_OBJECT_0 {
        return Err(Failure::Session);
    }
    Ok(())
}

fn environment() -> Vec<u16> {
    let mut block = Vec::new();
    for (name, value) in env::vars_os() {
        let key = name.to_string_lossy().to_ascii_uppercase();
        if key.starts_with("IVORAIGE_") || key.starts_with("NODE_") {
            continue;
        }
        let mut pair = name;
        pair.push("=");
        pair.push(value);
        block.extend(wide(&pair));
    }
    block.push(0);
    block
}

fn graphical(argument: Option<&str>) -> bool {
    matches!(argument, None | Some("--tray-only"))
}

// No shell. The caller builds arguments from fixed flags, validated UUIDs
// and quoted absolute Windows paths without a trailing separator.
fn spawn_normal(exe: &Path, argument: Option<&str>, stdio: Option<[HANDLE; 3]>) -> Result<Handle> {
    let token = restricted(graphical(argument))?;
    let directory = wide(exe.parent().ok_or(Failure::Location)?.as_os_str());
    let mut line = format!("\"{}\"", exe.display());
    if let Some(arg) = argument {
        line.push(' ');
        line.push_str(arg);
    }
    let mut command = wide(OsStr::new(&line));
    let program = wide(exe.as_os_str());
    let vars = environment();
    let flags = CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT;
    let mut startup = STARTUPINFOW {
        cb: size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    if let Some([input, output, error]) = stdio {
        startup.dwFlags = STARTF_USESTDHANDLES;
        startup.hStdInput = input;
        startup.hStdOutput = output;
        startup.hStdError = error;
    }
    let mut info = PROCESS_INFORMATION::default();
    unsafe {
        let ok = match token {
            Some(handle) => CreateProcessAsUserW(
                handle.0,
                program.as_ptr(),
                command.as_mut_ptr(),
                null(),
                null(),
                i32::from(stdio.is_some()),
                flags,
                vars.as_ptr().cast(),
                directory.as_ptr(),
                &startup,
                &mut info,
            ),
            None => CreateProcessW(
                program.as_ptr(),
                command.as_mut_ptr(),
                null(),
                null(),
                i32::from(stdio.is_some()),
                flags,
                vars.as_ptr().cast(),
                directory.as_ptr(),
                &startup,
                &mut info,
            ),
        };
        if ok == 0 {
            return Err(Failure::Session);
        }
        let process = Handle(info.hProcess);
        let _thread = Handle(info.hThread);
        Ok(process)
    }
}

fn finished(process: &Handle, wait: u32) -> Result<u32> {
    unsafe {
        let mut code = 0;
        if WaitForSingleObject(process.0, wait) != WAIT_OBJECT_0
            || GetExitCodeProcess(process.0, &mut code) == 0
        {
            return Err(Failure::Session);
        }
        Ok(code)
    }
}

pub fn run_normal(exe: &Path, argument: Option<&str>) -> Result<u32> {
    let process = spawn_normal(exe, argument, None)?;
    // The regular GUI launcher reports failures itself. The quiet tray
    // launcher exits after icon acknowledgement, so check its exit status.
    if argument.is_none() {
        return Ok(0);
    }
    // Never drop a still-running shared installer on a probe timeout.
    let wait = if argument == Some("/silent /install") {
        u32::MAX
    } else {
        15000
    };
    finished(&process, wait)
}

// EOF on the private stdin releases the coordinator's data leases, including
// if the worker dies. Never use a window, plugin, or an unauthenticated port
// to request host shutdown.
pub(super) struct Host {
    input: std::io::PipeWriter,
    lines: std::sync::mpsc::Receiver<String>,
    process: Handle,
}

impl Host {
    pub fn inspect(install: &ivoraige_setup::Installation, version: &Path) -> Result<Self> {
        use std::{
            fs::File,
            io::{BufRead, BufReader, Read, pipe},
            os::windows::io::AsRawHandle,
            sync::mpsc,
            thread,
        };
        let (read, input) = pipe()?;
        let (output, write) = pipe()?;
        let errors = File::create("NUL")?;
        let handles = [
            read.as_raw_handle(),
            write.as_raw_handle(),
            errors.as_raw_handle(),
        ];
        for handle in handles {
            if unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) }
                == 0
            {
                return Err(Failure::Session);
            }
        }
        let node = version.join("runtime/node.exe");
        let js = version.join("app/src/windows-maintenance.mjs");
        let args = format!(
            r#""{}" "{}" {} {}"#,
            js.display(),
            install.root.display(),
            install.state.install_id,
            install.state.revision
        );
        let process = spawn_normal(&node, Some(&args), Some(handles))?;
        drop((read, write, errors));
        let (channel, lines) = mpsc::channel();
        thread::Builder::new().spawn(move || {
            for line in BufReader::new(output.take(128)).lines() {
                let Ok(line) = line else { break };
                if channel.send(line).is_err() {
                    break;
                }
            }
        })?;
        let host = Self {
            input,
            lines,
            process,
        };
        host.expect("IDLE")?;
        Ok(host)
    }

    fn expect(&self, expected: &str) -> Result {
        let line = self
            .lines
            .recv_timeout(std::time::Duration::from_secs(30))
            .map_err(|_| Failure::Busy)?;
        if line != expected {
            return Err(Failure::Busy);
        }
        Ok(())
    }

    pub fn close(&mut self) -> Result {
        use std::io::Write;
        self.input
            .write_all(b"CLOSE\n")
            .map_err(|_| Failure::Busy)?;
        self.expect("LOCKED")
    }

    pub fn release(mut self) -> Result {
        use std::io::Write;
        self.input
            .write_all(b"RELEASE\n")
            .map_err(|_| Failure::Busy)?;
        self.expect("RELEASED")?;
        drop(self.input);
        if finished(&self.process, 5000)? != 0 {
            return Err(Failure::Busy);
        }
        Ok(())
    }
}

pub fn start(root: &Path, argument: Option<&'static str>) -> Result {
    let exe = root.join(GUI);
    if argument == Some("--remove-login") && !exe.is_file() {
        return Ok(());
    }
    loop {
        let result = run_normal(&exe, argument).and_then(|code| {
            if code == 0 {
                Ok(())
            } else {
                Err(Failure::Session)
            }
        });
        if result.is_ok() || !graphical(argument) {
            return result;
        }
        let choice = unsafe {
            MessageBoxW(
                null_mut(),
                w!(
                    "ivoraige 已安装，但未能启动。请重试或从开始菜单打开。\n\nivoraige is installed. Retry or open it from Start."
                ),
                w!("ivoraige"),
                MB_RETRYCANCEL | MB_ICONWARNING,
            )
        };
        if choice != IDRETRY {
            return result;
        }
    }
}
