// SPDX-License-Identifier: MIT
//! The per-account download queue has the lifetime of a single installation.
//! Never enumerate other profiles, remove arbitrary trees or follow junctions.
use super::{Failure, Result, files::real, install_id};
use std::{ffi::OsStr, fs, path::Path};

fn payload(name: &str) -> bool {
    if matches!(name, "current.json" | "update.json") {
        return true;
    }
    let Some((version, suffix)) = name
        .strip_prefix("ivoraige-")
        .and_then(|s| s.split_once('-'))
    else {
        return false;
    };
    ivoraige_setup::valid_version(version)
        && matches!(
            suffix,
            "windows-x64-online.exe"
                | "win32-x64-runtime.tgz"
                | "win32-x64-cli.tgz"
                | "win32-x64-pages.tgz"
                | "win32-x64-desktop.tgz"
                | "win32-x64-tray.tgz"
        )
}

fn remove_file(path: &Path) {
    if real(path, false) == Ok(true) {
        let _ = fs::remove_file(path);
    }
}

pub(super) fn discard(local: &Path, id: &OsStr) -> Result {
    if !local.is_absolute() {
        return Err(Failure::Location);
    }
    let parent = local.join("ivoraige-updates");
    let queue = parent.join(install_id(id)?);
    if !real(&parent, true)? || !real(&queue, true)? {
        return Ok(());
    }
    for item in fs::read_dir(&queue)?.flatten() {
        let name = item.file_name();
        let Some(name) = name.to_str() else { continue };
        if matches!(
            name,
            "state.sqlite"
                | "state.sqlite-journal"
                | "state.sqlite-wal"
                | "state.sqlite-shm"
                | "tray.hint"
        ) {
            remove_file(&item.path());
            continue;
        }
        let Some(token) = name.strip_prefix("candidate-") else {
            continue;
        };
        let folder = item.path();
        if install_id(OsStr::new(token)).is_err() || real(&folder, true) != Ok(true) {
            continue;
        }
        if let Ok(files) = fs::read_dir(&folder) {
            for file in files.flatten() {
                if file.file_name().to_str().is_some_and(payload) {
                    remove_file(&file.path());
                }
            }
        }
        let _ = fs::remove_dir(&folder);
    }
    let _ = fs::remove_dir(queue);
    let _ = fs::remove_dir(parent);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remove_only_the_uninstalled_queue_and_declared_download_names() {
        let root = tempfile::tempdir().unwrap();
        let id = OsStr::new("3867d9c1-9ccb-4053-8851-3fd42f03fd14");
        let parent = root.path().join("ivoraige-updates");
        let queue = parent.join(id);
        let version = queue.join("candidate-3867d9c1-9ccb-4053-8851-3fd42f03fd14");
        fs::create_dir_all(&version).unwrap();
        let program = version.join("ivoraige-0.1.1-windows-x64-online.exe");
        let archive = version.join("ivoraige-0.1.1-win32-x64-cli.tgz");
        let data = version.join("personal.txt");
        let database = queue.join("state.sqlite");
        let other = parent.join("other");
        for path in [&program, &archive, &data, &database, &other] {
            fs::write(path, b"test").unwrap();
        }
        assert!(discard(root.path(), OsStr::new("..")).is_err());
        discard(root.path(), id).unwrap();
        assert!(!program.exists() && !archive.exists() && !database.exists());
        assert!(data.exists() && other.exists());
        fs::remove_file(data).unwrap();
        discard(root.path(), id).unwrap();
        assert!(!queue.exists() && other.exists());
    }
}
