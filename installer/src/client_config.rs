// SPDX-License-Identifier: MIT
use super::{Result, active, child};
use std::{path::Path, process::Stdio};

// Both native windows call the same generator as the paired workbench.
// A stale, missing or unselected active slot must not produce a command.
pub fn configuration(kit: &Path) -> Result<slint::SharedString> {
    let slot = active::read(kit)?;
    if slot.receipt["active"]["mcp"] != true {
        return Err("MCP unavailable".into());
    }
    let app = slot.root.join("app");
    let output = child(&slot.root.join("node.exe"))
        .current_dir(&app)
        .arg(app.join("src/mcp-configuration.mjs"))
        .arg(slot.data.join("store.sqlite"))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()?;
    if !output.status.success()
        || active::read(kit)?.receipt["revision"] != slot.receipt["revision"]
    {
        return Err("Configuration unavailable".into());
    }
    let configuration: serde_json::Value = serde_json::from_slice(&output.stdout)?;
    Ok(serde_json::to_string_pretty(&configuration)?.into())
}
