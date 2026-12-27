// SPDX-License-Identifier: MIT
//! Format 2 component staging. The wizard owns both private directories and
//! supplies setup.json (the trust root) from its own embedded resources.
#[path = "components/archive.rs"]
mod archive;
#[path = "components/plan.rs"]
mod plan;
#[cfg(test)]
#[path = "components/tests.rs"]
pub(crate) mod tests;

use base64::prelude::*;
use ed25519_dalek::{Signature, VerifyingKey, pkcs8::DecodePublicKey};
use ivoraige_setup::Entries;
use serde_json::Value;
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

type Checked<T> = Result<T, Box<dyn std::error::Error>>;
const VERSION: &str = env!("CARGO_PKG_VERSION");

pub struct Staged {
    pub files: Vec<String>,
    pub setup: Value,
    pub envelope: Value,
    pub webview2: Option<Dependency>,
}

pub struct Dependency {
    file: String,
    bytes: u64,
    sha256: String,
}

impl Dependency {
    // Only called when the selected desktop actually needs the shared runtime.
    pub fn verify(&self, source: &Path) -> Result<PathBuf, String> {
        archive::verify(source, self, |stream| {
            std::io::copy(stream, &mut std::io::sink())?;
            Ok(())
        })
        .map(|()| source.join(&self.file))
        .map_err(|err| err.to_string())
    }
}

fn reparse(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn input(path: &Path) -> Checked<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        options
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(FILE_SHARE_READ);
    }
    #[cfg(not(windows))]
    if !fs::symlink_metadata(path)?.is_file() {
        return Err("Expected a regular input file".into());
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || reparse(&meta) {
        return Err("Expected a regular input file".into());
    }
    Ok(file)
}

fn json(path: &Path, limit: u64) -> Checked<Value> {
    let mut bytes = Vec::new();
    input(path)?.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err("Component metadata exceeds size limit".into());
    }
    Ok(serde_json::from_slice(&bytes)?)
}

fn exact(record: &Value, keys: &[&str]) -> Checked<()> {
    if !record
        .as_object()
        .is_some_and(|map| map.len() == keys.len() && keys.iter().all(|key| map.contains_key(*key)))
    {
        return Err("Unexpected component metadata fields".into());
    }
    Ok(())
}

fn text(value: &Value) -> Checked<&str> {
    value
        .as_str()
        .ok_or_else(|| "Expected a string in component metadata".into())
}

fn directory(path: &Path) -> Checked<()> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir() || reparse(&meta) {
        return Err("Expected a private staging directory".into());
    }
    Ok(())
}

fn configuration(source: &Path) -> Checked<Value> {
    directory(source)?;
    let setup = json(&source.join("setup.json"), 64 * 1024)?;
    exact(&setup, &["product", "format", "version", "channel"])?;
    let channel = &setup["channel"];
    exact(channel, &["manifest", "publicKey"])?;
    if setup["product"] != "ivoraige"
        || plan::number(&setup["format"])? != 2
        || setup["version"] != VERSION
        || text(&channel["manifest"])?.is_empty()
    {
        return Err("Incorrect setup identity".into());
    }
    Ok(setup)
}

fn authenticate(setup: &Value, envelope: &Value) -> Checked<Value> {
    let key = VerifyingKey::from_public_key_pem(text(&setup["channel"]["publicKey"])?)?;
    exact(envelope, &["payload", "signature"])?;
    let payload = BASE64_STANDARD.decode(text(&envelope["payload"])?)?;
    let signature = Signature::from_slice(&BASE64_STANDARD.decode(text(&envelope["signature"])?)?)?;
    key.verify_strict(&payload, &signature)
        .map_err(|_| "Invalid component signature")?;
    Ok(serde_json::from_slice(&payload)?)
}

fn manifest(source: &Path, offline: bool) -> Checked<(Value, Value, Value)> {
    let setup = configuration(source)?;
    let name = if offline {
        "offline.json"
    } else {
        "current.json"
    };
    let envelope = json(&source.join(name), 16 * 1024 * 1024)?;
    let payload = authenticate(&setup, &envelope)?;
    Ok((payload, setup, envelope))
}

// No network for a local change or rollback. A pinned, previously
// installed catalog can be used after the online check period. Authenticate
// the exact saved version. Recovery verifies in place without copying.
pub fn restore(
    source: &Path,
    previous: &Path,
    version: &str,
    selection: &Entries,
    output: Option<&Path>,
) -> Checked<Staged> {
    let mut setup = configuration(source)?;
    directory(previous).map_err(|_| StageError::NeedArchive)?;
    let envelope = json(&previous.join("catalog.json"), 16 * 1024 * 1024)
        .map_err(|_| StageError::NeedArchive)?;
    let payload = authenticate(&setup, &envelope).map_err(|_| StageError::NeedArchive)?;
    let offline = payload["offline"] == true;
    let plan = plan::for_version(&payload, offline, selection, 0, version)
        .map_err(|_| StageError::NeedArchive)?;
    let mut files = Vec::new();
    let output = output.map(destination).transpose()?;
    for package in plan.packages {
        archive::reuse(previous, package, output.as_deref(), &mut files)?;
    }
    setup["version"] = version.into();
    Ok(Staged {
        files,
        setup,
        envelope,
        webview2: None,
    })
}

fn now(offline: bool) -> Checked<u128> {
    Ok(if offline {
        0
    } else {
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis()
    })
}

// A separate invocation after user consent re-authenticates the signed
// catalog. The already staged program archives are not opened again.
pub fn webview2(source: &Path, offline: bool) -> Result<Dependency, String> {
    fn read(source: &Path, offline: bool) -> Checked<Dependency> {
        let (value, _, _) = manifest(source, offline)?;
        let desktop = Entries {
            web: false,
            tray: false,
            desktop: true,
        };
        plan::validate(&value, offline, &desktop, now(offline)?)?
            .webview2
            .ok_or_else(|| "No WebView2 installer in this package".into())
    }
    read(source, offline).map_err(|err| err.to_string())
}

#[cfg(test)]
fn stage(
    source: &Path,
    offline: bool,
    selection: &Entries,
    output: &Path,
) -> Result<Staged, String> {
    stage_from(source, offline, selection, output, None).map_err(|err| err.to_string())
}

#[derive(Debug, PartialEq)]
pub enum StageError {
    NeedArchive,
    Write,
}
impl std::fmt::Display for StageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::NeedArchive => "Download a fresh copy of the selected components",
            Self::Write => "Cannot write staged program files",
        })
    }
}
impl std::error::Error for StageError {}

fn destination(path: &Path) -> Checked<PathBuf> {
    directory(path).map_err(|_| StageError::Write)?;
    // Preserve the extended-length prefix for deep npm paths on Windows.
    Ok(fs::canonicalize(path).map_err(|_| StageError::Write)?)
}

pub fn stage_from(
    source: &Path,
    offline: bool,
    selection: &Entries,
    output: &Path,
    previous: Option<&Path>,
) -> Checked<Staged> {
    let output = destination(output)?;
    if fs::read_dir(&output)
        .map_err(|_| StageError::Write)?
        .next()
        .is_some()
    {
        return Err(StageError::Write.into());
    }
    let (manifest, setup, envelope) = manifest(source, offline)?;
    let plan = plan::validate(&manifest, offline, selection, now(offline)?)?;
    let mut files = Vec::new();
    for package in plan.packages {
        if !offline
            && let Some(from) = previous
            && !source.join(&package.asset.file).try_exists()?
        {
            archive::reuse(from, package, Some(&output), &mut files)?;
        } else {
            archive::unpack(source, package, &output, &mut files)?;
        }
    }
    Ok(Staged {
        files,
        setup,
        envelope,
        webview2: plan.webview2,
    })
}
