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
    // Node uses regular DOS/UNC paths for the same root in its state checks.
    #[cfg(windows)]
    if let Some(path) = root.to_str().and_then(|p| p.strip_prefix(r"\\?\")) {
        if let Some(unc) = path.strip_prefix(r"UNC\") {
            return Ok(PathBuf::from(format!(r"\\{unc}")));
        }
        if path.as_bytes().get(1) == Some(&b':') {
            return Ok(PathBuf::from(path));
        }
    }
    Ok(root.to_path_buf())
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

pub(super) fn command(install: Installation, data: PathBuf, entry: Entry) -> Result<Command> {
    let state = install.state;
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
        node.creation_flags(0x08000000); // CREATE_NO_WINDOW, keep redirected stderr
    }
    node.arg(script)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_COMPILE_CACHE")
        .env_remove("NODE_REDIRECT_WARNINGS")
        .env_remove("NODE_V8_COVERAGE")
        .env_remove("IVORAIGE_STORE")
        .env_remove("IVORAIGE_CHANNEL_ROOT")
        .env_remove("IVORAIGE_CHANNEL_VARIANT")
        .env_remove("IVORAIGE_DESKTOP_NODE")
        .env_remove("IVORAIGE_DESKTOP_APP_ROOT")
        .env("IVORAIGE_INSTALL_ROOT", install.root)
        .env("IVORAIGE_INSTALL_REVISION", &state.revision)
        .env(
            "IVORAIGE_INSTALL_STATE",
            serde_json::to_string(&state).map_err(|_| "Cannot serialize installation record")?,
        )
        .env("IVORAIGE_APP_ROOT", app)
        .env("IVORAIGE_DATA_DIR", data);
    Ok(node)
}

pub fn run(entry: Entry) -> i32 {
    fn start(entry: Entry) -> Result<i32> {
        let exe = env::current_exe().map_err(|_| "Cannot locate launcher")?;
        let install = Installation::read(root(&exe, entry)?)?;
        let data = data_dir(
            env::var_os("IVORAIGE_DATA_DIR"),
            env::var_os("LOCALAPPDATA"),
        )?;
        // status() inherits cwd and all three streams and waits for the real exit.
        let status = command(install, data, entry)?
            .args(env::args_os().skip(1))
            .status()
            .map_err(|_| "Cannot start the installed Node runtime")?;
        Ok(status.code().unwrap_or(1))
    }

    start(entry).unwrap_or_else(|reason| {
        eprintln!("Could not start ivoraige. {reason}. Check or repair the installation.");
        1
    })
}
