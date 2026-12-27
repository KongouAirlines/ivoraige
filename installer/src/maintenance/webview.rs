// SPDX-License-Identifier: MIT
use super::{Failure, Result, session};
use ivoraige_setup::Scope;
use std::{os::windows::process::CommandExt, path::Path, process::Command};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

pub fn available(version: &Path, scope: Scope) -> Result<bool> {
    let probe = match scope {
        Scope::Machine => "--check-webview2-machine",
        Scope::User => "--check-webview2",
    };
    let app = version.join("app/dist/native/ivoraige-desktop.exe");
    match session::run_normal(&app, Some(probe))? {
        0 => Ok(true),
        1 => Ok(false),
        _ => Err(Failure::Session),
    }
}

// Reached only after explicit consent and authentication of the corresponding
// Microsoft installer. A receipt or a successful exit alone is insufficient.
pub fn install(dependency: &Path, version: &Path, scope: Scope) -> Result {
    if scope == Scope::Machine {
        Command::new(dependency)
            .args(["/silent", "/install"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|_| Failure::Runtime)?;
    } else {
        session::run_normal(dependency, Some("/silent /install")).map_err(|_| Failure::Runtime)?;
    }
    if available(version, scope)? {
        Ok(())
    } else {
        Err(Failure::Runtime)
    }
}
