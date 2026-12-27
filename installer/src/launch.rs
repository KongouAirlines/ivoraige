// SPDX-License-Identifier: MIT
use super::{Installation, Result};
use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Entry {
    Gui,
    Console,
}

pub(super) fn root(exe: &Path, entry: Entry) -> Result<PathBuf> {
    let parent = exe.parent().ok_or("Missing installation location")?;
    // Only the PATH copy of the console launcher has this combination. The
    // installation directory itself may legitimately be named "bin".
    let from_bin = entry == Entry::Console
        && exe
            .file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("ivoraige.exe"))
        && parent
            .file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("bin"));
    let root = if from_bin {
        parent.parent().ok_or("Missing installation location")?
    } else {
        parent
    };
    Ok(ordinary_path(root))
}

#[cfg(windows)]
pub(super) const NO_WINDOW: u32 = 0x08000000;

pub(super) fn ordinary_path(root: &Path) -> PathBuf {
    // Node uses regular DOS/UNC paths for the same root in its state checks.
    #[cfg(windows)]
    if let Some(path) = root.to_str().and_then(|p| p.strip_prefix(r"\\?\")) {
        if let Some(unc) = path.strip_prefix(r"UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if path.as_bytes().get(1) == Some(&b':') {
            return PathBuf::from(path);
        }
    }
    root.to_path_buf()
}

pub(super) fn data_dir(explicit: Option<OsString>, local: Option<OsString>) -> Result<PathBuf> {
    let data = match explicit {
        Some(path) => PathBuf::from(path),
        None => PathBuf::from(local.ok_or("Missing local profile")?).join("ivoraige"),
    };
    if !data.is_absolute() {
        return Err("Expected an absolute data directory");
    }
    Ok(data)
}

pub(super) fn command(install: &Installation, data: &Path, entry: Entry) -> Result<Command> {
    let state = &install.state;
    let version = install.root.join("versions").join(&state.active.id);
    let app = version.join("app");
    let script = app.join(match entry {
        Entry::Gui => "src/windows-launch.mjs",
        Entry::Console => "src/cli.mjs",
    });
    let mut node = Command::new(version.join("runtime/node.exe"));
    #[cfg(windows)]
    if entry == Entry::Gui {
        use std::os::windows::process::CommandExt;
        node.creation_flags(NO_WINDOW); // CREATE_NO_WINDOW, keep redirected stderr
    }
    node.arg(script);
    configure(&mut node, install, &app, data)?;
    Ok(node)
}

pub(super) fn configure(
    child: &mut Command,
    install: &Installation,
    app: &Path,
    data: &Path,
) -> Result<()> {
    let state = &install.state;
    child
        .env_remove("IVORAIGE_STARTUP_VIEW")
        .env_remove("IVORAIGE_START_MINIMIZED")
        .env_remove("IVORAIGE_TRAY_ACK")
        .env_remove("IVORAIGE_TRAY_KEY")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_COMPILE_CACHE")
        .env_remove("NODE_REDIRECT_WARNINGS")
        .env_remove("NODE_V8_COVERAGE")
        .env_remove("IVORAIGE_STORE")
        .env_remove("IVORAIGE_DESKTOP_NODE")
        .env_remove("IVORAIGE_DESKTOP_APP_ROOT")
        .env("IVORAIGE_INSTALL_ROOT", &install.root)
        .env("IVORAIGE_INSTALL_REVISION", &state.revision)
        .env(
            "IVORAIGE_INSTALL_STATE",
            serde_json::to_string(&state).map_err(|_| "Cannot serialize installation record")?,
        )
        .env("IVORAIGE_APP_ROOT", app)
        .env("IVORAIGE_DATA_DIR", data);
    Ok(())
}

#[cfg(windows)]
fn isolate_gui_streams() {
    use windows_sys::Win32::{
        Foundation::{HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, SetHandleInformation},
        System::Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
    };
    // Command duplicates the streams it forwards to Node. If the originals
    // are also inheritable, a tray or desktop can keep extra, unnamed copies
    // open after the launcher exits. Keep our own handles usable for diagnostics.
    for kind in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        let handle = unsafe { GetStdHandle(kind) };
        if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
            unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
        }
    }
}

pub fn run(entry: Entry) -> i32 {
    fn start(entry: Entry, args: &[OsString]) -> Result<i32> {
        let exe = env::current_exe().map_err(|_| "Cannot locate launcher")?;
        let root = root(&exe, entry)?;
        #[cfg(windows)]
        if entry == Entry::Gui
            && let Some(mode) = super::tray::login_request(args)?
        {
            // A missing receipt is not a reason to run a guessed helper.
            // Report a real sharing failure from an identified shortcut.
            return match Installation::read(root) {
                Ok(install) => super::tray::login_link(&install, mode),
                Err(_) if mode == "remove-login" => Ok(0),
                Err(reason) => Err(reason),
            };
        }
        // A receipt watcher can wake during preparation. Its metadata-only
        // probe must never turn maintenance contention into "tray removed".
        #[cfg(windows)]
        if entry == Entry::Gui && args == ["--tray-state"] {
            let install = Installation::read(root)?;
            serde_json::to_writer(std::io::stdout(), &install.state)
                .map_err(|_| "Cannot write installed tray state")?;
            println!();
            return Ok(0);
        }
        // Hold a shared handle only while resolving and dispatching. A process
        // already in use is accounted for separately by the maintenance worker.
        #[cfg(windows)]
        let dispatch = {
            use std::os::windows::fs::OpenOptionsExt;
            match std::fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(root.join("maintenance/use.lock"))
            {
                Ok(file) => Some(file),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(_) => return Err("Installation is currently being serviced"),
            }
        };
        #[cfg(windows)]
        if root
            .join("maintenance/change.json")
            .try_exists()
            .unwrap_or(true)
        {
            return Err("Finish maintenance by reopening setup");
        }
        let install = Installation::read(root)?;
        let data = data_dir(
            env::var_os("IVORAIGE_DATA_DIR"),
            env::var_os("LOCALAPPDATA"),
        )?;
        let mut node = command(&install, &data, entry)?;
        #[cfg(windows)]
        if entry == Entry::Gui {
            isolate_gui_streams();
            if let Some(code) = super::tray::dispatch(&install, &data, args, &mut node)? {
                return Ok(code);
            }
        }
        // Inherit all streams and the working directory, release the dispatch
        // gate as soon as the installed runtime holds its own executable open.
        let mut child = node
            .args(args)
            .spawn()
            .map_err(|_| "Cannot start the installed Node runtime")?;
        #[cfg(windows)]
        drop(dispatch);
        let status = child
            .wait()
            .map_err(|_| "Cannot wait for the installed Node runtime")?;
        Ok(status.code().unwrap_or(1))
    }

    let args: Vec<_> = env::args_os().skip(1).collect();
    let result = start(entry, &args);
    // An unreadable receipt or missing runtime can fail before Node starts.
    #[cfg(windows)]
    if entry == Entry::Gui {
        super::tray::report(&args, result);
    }
    result.unwrap_or_else(|reason| {
        #[cfg(windows)]
        if reason == super::tray::BASIC_FAILED {
            eprintln!("{reason}");
            return 1;
        }
        eprintln!("Could not start ivoraige. {reason}. Check or repair the installation.");
        1
    })
}
