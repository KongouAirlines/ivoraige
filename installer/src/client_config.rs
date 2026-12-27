// SPDX-License-Identifier: MIT
use super::{Result, settings_app, settings_process::child};
use std::{path::Path, process::Stdio};

// Both native windows call the same generator as the paired workbench.
// A stale, missing or unselected active slot must not produce a command.
pub fn configuration(kit: &Path) -> Result<slint::SharedString> {
    let slot = settings_app(kit)?;
    if !slot.mcp {
        return Err("MCP unavailable".into());
    }
    let app = slot.root.join("app");
    let output = child(&slot.runtime)
        .current_dir(&app)
        .arg(app.join("src/mcp-configuration.mjs"))
        .arg(slot.data.join("store.sqlite"))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()?;
    if !output.status.success() || settings_app(kit)?.revision != slot.revision {
        return Err("Configuration unavailable".into());
    }
    let configuration: serde_json::Value = serde_json::from_slice(&output.stdout)?;
    Ok(serde_json::to_string_pretty(&configuration)?.into())
}
