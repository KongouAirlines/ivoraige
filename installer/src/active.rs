// SPDX-License-Identifier: MIT
use serde_json::Value;
use std::{
    env, fs,
    path::{Path, PathBuf},
};

// CLI and graphical launches both resolve the active slot at invocation time.
// Do not use the maintenance runtime or depend on the caller's working directory.
pub struct Active {
    pub root: PathBuf,
    pub data: PathBuf,
    pub receipt: Value,
}

pub fn read(kit: &Path) -> super::Result<Active> {
    let receipt: Value = serde_json::from_slice(&fs::read(kit.join("installation.json"))?)?;
    let id = receipt["active"]["id"].as_str().ok_or("Missing release")?;
    if receipt["product"] != "ivoraige"
        || receipt["format"] != 1
        || id.len() != 44
        || !id.starts_with("release-")
        || !id[8..].bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
    {
        return Err("Invalid release".into());
    }
    let data = match receipt["scope"].as_str() {
        Some("user") => PathBuf::from(
            receipt["dataDir"]
                .as_str()
                .ok_or("Missing data directory")?,
        ),
        Some("machine") => {
            PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("No local profile")?).join("ivoraige")
        }
        _ => return Err("Invalid install scope".into()),
    };
    if !data.is_absolute() {
        return Err("Invalid data directory".into());
    }
    Ok(Active {
        root: kit.join(id),
        data,
        receipt,
    })
}
