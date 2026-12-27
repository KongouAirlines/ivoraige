// SPDX-License-Identifier: MIT
//! The installed launchers read their own record. Only maintenance discovery
//! consults the registry, independently for each installation scope.
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};

mod launch;
#[cfg(any(windows, test))]
mod registration;
#[cfg(windows)]
mod tray;
pub use launch::{Entry, run};
#[cfg(windows)]
pub use registration::discover;

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    User,
    Machine,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Entries {
    pub web: bool,
    pub desktop: bool,
    pub tray: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct Active {
    pub id: String,
    pub version: String,
    pub entries: Entries,
}

// JSON.parse treats 2, 2.0 and 2e0 alike. Keep the forwarded value an integer.
fn format_v2<'de, D: serde::Deserializer<'de>>(input: D) -> std::result::Result<u32, D::Error> {
    if f64::deserialize(input)? == 2.0 {
        Ok(2)
    } else {
        Err(serde::de::Error::custom("Expected installation format 2"))
    }
}

// Project only these fields into the environment. Maintenance may add other
// fields to the on-disk record, but cannot supply commands or a data path.
#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    product: String,
    #[serde(deserialize_with = "format_v2")]
    format: u32,
    pub install_id: String,
    pub scope: Scope,
    pub revision: String,
    pub active: Active,
}

#[derive(Debug)]
pub struct Installation {
    pub root: PathBuf,
    pub state: State,
}

fn lower_hex(b: u8) -> bool {
    b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
}

fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => lower_hex(b),
        })
}

pub fn valid_version(version: &str) -> bool {
    version.split('.').count() == 3
        && version.split('.').all(|n| {
            (1..=8).contains(&n.len())
                && (n == "0" || !n.starts_with('0'))
                && n.bytes().all(|b| b.is_ascii_digit())
        })
}

impl Active {
    pub fn valid(&self) -> bool {
        let version = &self.version;
        valid_version(version)
            && self
                .id
                .strip_prefix(version.as_str())
                .and_then(|suffix| suffix.strip_prefix('-'))
                .is_some_and(|hash| hash.len() == 12 && hash.bytes().all(lower_hex))
    }
}

impl Installation {
    pub fn read(root: PathBuf) -> Result<Self> {
        if !root.is_absolute() {
            return Err("Invalid installation location");
        }
        let bytes = fs::read(root.join("maintenance/installation.json"))
            .map_err(|_| "Missing or unreadable installation record")?;
        let record: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| "Malformed installation record")?;
        // Serde also accepts positional arrays for structs and externally tagged
        // objects for enum values. Match the JavaScript contract on disk.
        if !record["active"]["entries"].is_object() || !record["scope"].is_string() {
            return Err("Invalid installation scope or entries");
        }
        let state: State =
            serde_json::from_value(record).map_err(|_| "Malformed installation record")?;
        if state.product != "ivoraige"
            || !uuid(&state.install_id)
            || !uuid(&state.revision)
            || !state.active.valid()
        {
            return Err("Invalid installation identity or active version");
        }
        Ok(Self { root, state })
    }
}

#[cfg(test)]
mod tests;
