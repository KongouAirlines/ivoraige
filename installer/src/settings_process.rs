// SPDX-License-Identifier: MIT
use super::Result;
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

// Preview and installed settings use the same observer, startup controls and
// MCP client. Each entry resolves paths only from its own installation layout.
pub struct SettingsApp {
    pub root: PathBuf,
    pub data: PathBuf,
    pub runtime: PathBuf,
    pub tray: PathBuf,
    pub desktop: PathBuf,
    pub revision: String,
    pub key: String,
    pub tray_only: bool,
    pub mcp: bool,
}

pub fn child(path: &Path) -> Command {
    let mut c = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c.env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_COMPILE_CACHE")
        .env_remove("IVORAIGE_TRAY_ACK");
    c
}

impl SettingsApp {
    pub fn tray_command(&self) -> Command {
        let app = self.root.join("app");
        let mut command = child(&self.tray);
        command
            .current_dir(&self.root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .env("IVORAIGE_INSTALL_REVISION", &self.revision)
            .env("IVORAIGE_APP_ROOT", &app)
            .arg(&self.runtime)
            .arg(app.join("tray").join("bridge.mjs"))
            .arg(&self.data)
            .arg(&self.desktop)
            .arg(&self.key);
        command
    }

    // This short-lived tray mode reads or commits shell-owned settings. It
    // creates no icon, Node process, host, WebView or resident renderer.
    pub fn startup_options(&self, apply: Option<(bool, bool)>) -> Result<(bool, bool)> {
        let args = match apply {
            None => ["options", "", "default"],
            Some((host, login)) => [
                "save-options",
                if login { "on" } else { "off" },
                if host { "on" } else { "off" },
            ],
        };
        let output = self
            .tray_command()
            .args(args)
            .stdout(Stdio::piped())
            .output()?;
        if !output.status.success()
            || output.stdout.len() != 2
            || !output.stdout.iter().all(|b| matches!(b, b'0' | b'1'))
        {
            return Err("Startup settings unavailable".into());
        }
        Ok((output.stdout[0] == b'1', output.stdout[1] == b'1'))
    }
}
