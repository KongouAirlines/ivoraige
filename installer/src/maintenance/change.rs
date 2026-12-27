// SPDX-License-Identifier: MIT
//! Same-volume replacement of a registered installation. Both receipts
//! survive until Inno records which revision completed Windows integration.
use super::{
    CLI, Failure, GUI, Result,
    files::{self, Inventory, OWNED, RECORD, real},
    install_id, session, windows,
};
use ivoraige_setup::{Installation, Scope};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::Write,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

const JOURNAL: &str = "maintenance/change.json";
const LAUNCHERS: [&str; 3] = [GUI, CLI, "bin/ivoraige.exe"];
const PUBLISH: [&str; 5] = [GUI, CLI, "bin/ivoraige.exe", OWNED, RECORD];

fn exclusive(install: &Installation) -> Result<File> {
    let root = &install.root;
    let path = root.join("maintenance/use.lock");
    real(&path, false)?;
    let gate = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| Failure::Busy)?;
    if files::verify_record(root, install.state.scope, &install.state.install_id)? != install.state
    {
        return Err(Failure::Existing);
    }
    Ok(gate)
}

fn version(install: &Installation) -> PathBuf {
    install.root.join("versions").join(&install.state.active.id)
}

// Final occupancy is authoritative even when an older host has no
// coordination endpoint, or a CLI invocation is still finishing.
fn wait_free(files: &Inventory) -> Result {
    wait_idle(|| files.check())
}

fn wait_idle(probe: impl Fn() -> Result) -> Result {
    let started = Instant::now();
    loop {
        match probe() {
            Err(Failure::Busy) if started.elapsed() < Duration::from_secs(3) => {
                std::thread::sleep(Duration::from_millis(100))
            }
            result => return result,
        }
    }
}

fn stop(install: &Installation, coordinator: &Path) -> Result<Option<session::Host>> {
    let windows = windows::inspect(install).map_err(|_| Failure::WindowBusy)?;
    let mut host = if windows.host {
        Some(session::Host::inspect(install, coordinator).map_err(|_| Failure::HostBusy)?)
    } else {
        None
    };
    windows.close().map_err(|_| Failure::WindowBusy)?;
    if let Some(session) = &mut host {
        session.close().map_err(|_| Failure::HostBusy)?;
    }
    Ok(host)
}

pub(super) fn remove(install: &Installation) -> Result {
    let files = Inventory::read(install)?;
    let gate = exclusive(install)?;
    if real(&install.root.join(JOURNAL), false)? {
        return Err(Failure::Existing);
    }
    if let Some(host) = stop(install, &version(install))? {
        // The uninstall coordinator itself uses the runtime being removed.
        // Release it under the dispatch gate and recheck every binary.
        host.release()?;
    }
    wait_free(&files)?;
    if install.state.active.entries.tray {
        session::start(&install.root, Some("--remove-login"))?;
    }
    // Remove the record last. Hold the gate until launchers are gone.
    files.remove_locked(gate)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    id: String,
    before: String,
    after: String,
}

fn publish(from: &Path, root: &Path, scratch: &Path) -> Result {
    for name in PUBLISH {
        let source = from.join(name);
        let destination = root.join(name);
        let present = real(&destination, false)?;
        if real(&source, false)? {
            // Never write through an existing program file or hard link.
            let mut copy = File::create_new(scratch)?;
            std::io::copy(&mut File::open(&source)?, &mut copy)?;
            copy.sync_all()?;
            drop(copy);
            fs::rename(scratch, destination)?;
        } else if LAUNCHERS.contains(&name) {
            if present {
                fs::remove_file(destination)?;
            }
        } else {
            return Err(Failure::Existing);
        }
    }
    Ok(())
}

fn receipt(
    root: &Path,
    from: &Path,
    scope: Scope,
    id: &str,
    revision: &str,
) -> Result<Installation> {
    let state = files::verify_record(from, scope, id)?;
    if state.revision != revision {
        return Err(Failure::Existing);
    }
    Ok(Installation {
        root: root.to_owned(),
        state,
    })
}

pub(super) fn pending(root: &Path) -> Result<bool> {
    real(&root.join(JOURNAL), false)
}

// Only names under the two authenticated ownership inventories and the
// fixed transaction files can be retired. Unknown siblings are left alone.
fn discard(stage: &Path, before: &Path) {
    for folder in [before, stage] {
        for file in
            PUBLISH
                .into_iter()
                .chain(["maintenance/use.lock", "swap", "journal", "switching"])
        {
            let _ = fs::remove_file(folder.join(file));
        }
        for name in ["maintenance", "bin", "versions", ""] {
            let _ = fs::remove_dir(folder.join(name));
        }
    }
}

fn settle_locked(install: &Installation, completed: Option<&str>) -> Result {
    let root = &install.root;
    let state = &install.state;
    let path = root.join(JOURNAL);
    if !real(&path, false)? {
        return Err(Failure::Existing);
    }
    let j: Journal = serde_json::from_slice(&fs::read(&path)?).map_err(|_| Failure::Existing)?;
    if j.id != state.install_id
        || (state.revision != j.before && state.revision != j.after)
        || j.before == j.after
        || completed.is_some_and(|r| r != j.before && r != j.after)
    {
        return Err(Failure::Existing);
    }
    let stage = files::staging(root, &install_id(OsStr::new(&j.after))?);
    let before = stage.join("before");
    let old = receipt(root, &before, state.scope, &j.id, &j.before)?;
    let new = receipt(root, &stage, state.scope, &j.id, &j.after)?;
    if old.state.active.id == new.state.active.id {
        return Err(Failure::Existing);
    }
    let prior = Inventory::with_record(&old, &before)?;
    let replacement = Inventory::with_record(&new, &stage)?;
    let swap = stage.join("swap");
    if real(&swap, false)? {
        fs::remove_file(&swap)?;
    }
    if completed == Some(j.after.as_str()) {
        if state != &new.state {
            return Err(Failure::Existing);
        }
        prior.retire()?;
    } else {
        if real(&stage.join("switching"), false)? {
            publish(&before, root, &swap)?;
        }
        let node = version(&new).join("runtime/node.exe");
        if real(&node, false)? {
            wait_idle(|| files::available(&node))?;
        }
        replacement.retire()?;
        // Power loss before the version directory was moved.
        let unpublished = Installation::read(stage.clone()).map_err(|_| Failure::Existing)?;
        Inventory::read(&unpublished)?.retire()?;
    }
    fs::remove_file(path)?;
    discard(&stage, &before);
    Ok(())
}

pub(super) fn settle(install: &Installation, completed: Option<&str>) -> Result {
    let _gate = exclusive(install)?;
    settle_locked(install, completed)
}

pub(super) fn replace(previous: &Installation, stage: &Path) -> Result {
    let root = &previous.root;
    let state = &previous.state;
    let prior = Inventory::read(previous)?;
    let next = Installation::read(stage.to_owned()).map_err(|_| Failure::Existing)?;
    let destination = root.join("versions").join(&next.state.active.id);
    if stage != files::staging(root, &next.state.revision)
        || state.install_id != next.state.install_id
        || state.scope != next.state.scope
        || next.state.active.id == state.active.id
        || destination.try_exists()?
        || pending(root)?
    {
        return Err(Failure::Existing);
    }
    let before = stage.join("before");
    fs::create_dir(&before)?;
    fs::create_dir(before.join("bin"))?;
    fs::create_dir(before.join("maintenance"))?;
    let _gate = exclusive(previous)?;
    for name in PUBLISH {
        let file = root.join(name);
        if real(&file, false)? {
            fs::copy(file, before.join(name))?;
        }
    }
    let journal = Journal {
        id: state.install_id.clone(),
        before: state.revision.clone(),
        after: next.state.revision.clone(),
    };
    let mut log = File::create_new(stage.join("journal"))?;
    log.write_all(&serde_json::to_vec(&journal).map_err(|_| Failure::Write)?)?;
    log.sync_all()?;
    drop(log);
    fs::create_dir_all(root.join("versions"))?;
    fs::create_dir_all(root.join("bin"))?;
    // From here until Inno confirms registration, the launcher refuses new
    // work. An interrupted swap can be replayed with the old or new receipt.
    fs::rename(stage.join("journal"), root.join(JOURNAL))?;
    let result = (|| {
        fs::rename(version(&next), &destination)?;
        let host = stop(previous, &destination)?;
        wait_free(&prior)?;
        if state.active.entries.tray && !next.state.active.entries.tray {
            session::start(root, Some("--remove-login"))?;
        }
        File::create_new(stage.join("switching"))?;
        publish(stage, root, &stage.join("swap"))?;
        if let Some(host) = host {
            host.release()?;
        }
        Ok(())
    })();
    if result.is_err() {
        let active = Installation::read(root.clone()).map_err(|_| Failure::Existing)?;
        settle_locked(&active, None)?;
    }
    result
}
