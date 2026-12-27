// SPDX-License-Identifier: MIT
#![cfg_attr(windows, windows_subsystem = "windows")]
#[path = "../basic.rs"]
mod basic;
#[path = "../basic_window.rs"]
mod basic_window;
#[path = "../client_config.rs"]
mod client_config;
#[path = "../settings_process.rs"]
mod settings_process;

use ivoraige_setup::{Installation, State};
use settings_process::SettingsApp;
use std::{
    env,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// A settings window can outlive maintenance. Bind each action to the same
// installation, version and revision that launched it, including option writes.
fn resolve(
    root: &Path,
    snapshot: State,
    revision: &str,
    app: &Path,
    data: PathBuf,
    key: String,
) -> Result<SettingsApp> {
    let install = Installation::read(root.to_path_buf())?;
    let state = install.state;
    let entries = &state.active.entries;
    let directory = root.join("versions").join(&state.active.id);
    if state != snapshot || state.revision != revision || directory.join("app") != app {
        return Err("Installation changed".into());
    }
    if !entries.tray || entries.web || entries.desktop {
        return Err("Basic settings require the tray without a workbench".into());
    }
    if !data.is_absolute()
        || key.len() != 64
        || !key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("Invalid tray context".into());
    }
    Ok(SettingsApp {
        runtime: directory.join("runtime").join("node.exe"),
        tray: app.join("dist").join("tray").join("ivoraige-tray.exe"),
        desktop: PathBuf::new(),
        root: directory,
        revision: state.revision,
        data,
        key,
        tray_only: true,
        mcp: true,
    })
}

fn settings_app(root: &Path) -> Result<SettingsApp> {
    resolve(
        root,
        serde_json::from_str(&env::var("IVORAIGE_INSTALL_STATE")?)?,
        &env::var("IVORAIGE_INSTALL_REVISION")?,
        Path::new(&env::var("IVORAIGE_APP_ROOT")?),
        env::var("IVORAIGE_DATA_DIR")?.into(),
        env::var("IVORAIGE_TRAY_KEY")?,
    )
}

fn run() -> Result<()> {
    let mut args = env::args_os().skip(1);
    if args.next().as_deref() != Some("--basic-settings".as_ref()) {
        return Err("Expected --basic-settings".into());
    }
    let first = match args.next() {
        None => false,
        Some(flag) if flag == "--first" && args.next().is_none() => true,
        _ => return Err("Invalid settings arguments".into()),
    };
    let app = PathBuf::from(env::var("IVORAIGE_APP_ROOT")?);
    if env::current_exe()?.canonicalize()?
        != app.join("dist/tray/ivoraige-settings.exe").canonicalize()?
    {
        return Err("Settings path changed".into());
    }
    basic::run(env::var("IVORAIGE_INSTALL_ROOT")?.into(), first)
}

fn main() {
    if run().is_err() {
        eprintln!("Cannot open basic settings. Reopen ivoraige or repair the installation.");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn settings_follow_only_the_current_tray_only_receipt() -> Result<()> {
        let root = tempfile::tempdir()?;
        let root = root.path();
        let record = root.join("maintenance/installation.json");
        fs::create_dir(root.join("maintenance"))?;
        let dir = root.join("versions/0.1.0-012345abcdef");
        let app = dir.join("app");
        let revision = "aaaaaaaa-1111-2222-3333-444444444444";
        let snapshot = json!({
            "product":"ivoraige","format":2,"scope":"machine",
            "installId":"bbbbbbbb-1111-2222-3333-444444444444","revision":revision,
            "active":{"version":"0.1.0","id":"0.1.0-012345abcdef",
                "entries":{"web":false,"desktop":false,"tray":true}}
        });
        let read = |state, path: &Path, key| {
            resolve(
                root,
                serde_json::from_value(state)?,
                revision,
                path,
                root.join("data"),
                key,
            )
        };
        let key = || "a".repeat(64);
        fs::write(&record, snapshot.to_string())?;
        let slot = read(snapshot.clone(), &app, key())?;
        assert!(slot.mcp && slot.tray_only && slot.desktop.as_os_str().is_empty());
        assert_eq!(slot.tray, app.join("dist/tray/ivoraige-tray.exe"));
        assert_eq!(slot.runtime, dir.join("runtime/node.exe"));
        let command = slot.tray_command();
        assert_eq!(Path::new(command.get_program()), slot.tray);
        let args: Vec<_> = command.get_args().collect();
        assert_eq!(args.len(), 5);
        assert_eq!(Path::new(args[0]), slot.runtime);
        assert_eq!(Path::new(args[1]), app.join("tray/bridge.mjs"));
        assert_eq!(Path::new(args[2]), slot.data);
        assert!(args[3].is_empty());
        assert_eq!(args[4], slot.key.as_str());
        assert!(!slot.data.exists());
        assert!(read(snapshot.clone(), root, key()).is_err());
        assert!(read(snapshot.clone(), &app, "x".repeat(64)).is_err());
        for id in ["desktop", "web", "tray"] {
            let mut changed = snapshot.clone();
            changed["active"]["entries"][id] = (id != "tray").into();
            fs::write(&record, changed.to_string())?;
            assert!(read(changed, &app, key()).is_err());
        }
        let mut newer = snapshot.clone();
        newer["revision"] = "cccccccc-1111-2222-3333-444444444444".into();
        fs::write(&record, newer.to_string())?;
        assert!(read(snapshot, &app, key()).is_err());
        assert!(read(newer, &app, key()).is_err());
        Ok(())
    }
}
