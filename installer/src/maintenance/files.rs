// SPDX-License-Identifier: MIT
//! Publish the active record last. Rollback and uninstall never enumerate
//! arbitrary files under the user's selected directory for deletion.
use super::{CLI, Failure, GUI, Result, security};
use ivoraige_setup::{Active, Entries, Installation, Scope, State};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs::{self, OpenOptions},
    io::ErrorKind,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_WRITE_DATA, MoveFileW,
};

pub(super) const CHANNEL: &str = "maintenance/channel.json";
pub(super) const RECORD: &str = "maintenance/installation.json";
pub(super) const OWNED: &str = "maintenance/owned.json";
const MEMBERS: [&str; 5] = ["versions", "bin", CLI, GUI, "maintenance"];

pub fn staging(root: &Path, id: &str) -> PathBuf {
    root.join(format!(".ivoraige-{id}"))
}

pub fn empty_target(root: &Path, scope: Scope) -> Result<bool> {
    security::location(root, scope)?;
    let created = !root.try_exists().map_err(|_| Failure::Location)?;
    if created {
        fs::create_dir_all(root).map_err(|_| Failure::Location)?;
        if let Err(e) = security::location(root, scope) {
            let _ = fs::remove_dir(root);
            return Err(e);
        }
    }
    if fs::read_dir(root)
        .map_err(|_| Failure::Location)?
        .next()
        .is_some()
    {
        return Err(Failure::Location);
    }
    Ok(created)
}

pub fn write_receipt(
    stage: &Path,
    record: &serde_json::Value,
    files: Vec<String>,
    created: bool,
    previous: Option<Retained>,
) -> Result {
    let owned = serde_json::json!({
        "revision":record["revision"], "files":files, "created":created, "previous":previous,
    });
    fs::create_dir(stage.join("maintenance"))?;
    fs::File::create_new(stage.join("maintenance/use.lock"))?;
    fs::write(stage.join(OWNED), owned.to_string())?;
    fs::write(stage.join(RECORD), record.to_string())?;
    Ok(())
}

// Unlike Windows rename with replacement, this also protects a file that
// arrives between validation and publication.
fn move_member(from: &Path, to: &Path, member: &str) -> Result {
    let from = security::wide(from.join(member).as_os_str());
    let to = security::wide(to.join(member).as_os_str());
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
        return Err(Failure::Write);
    }
    Ok(())
}

pub fn commit(stage: &Path, root: &Path) -> Result {
    // Both paths share a volume. A preexisting empty directory keeps its
    // identity and ACL. Never replace another application or a new file.
    if fs::read_dir(root)?.any(|e| e.map_or(true, |item| item.path() != stage)) {
        return Err(Failure::Location);
    }
    for (index, member) in MEMBERS.iter().enumerate() {
        if move_member(stage, root, member).is_err() {
            for old in MEMBERS[..index].iter().rev() {
                let _ = move_member(root, stage, old);
            }
            return Err(Failure::Write);
        }
    }
    Ok(())
}

// An interrupted publication can only split MEMBERS at one boundary. Do not
// guess which copy is ours when a name exists on both sides.
pub(super) fn published_prefix(
    stage: &Path,
    root: &Path,
    scope: Scope,
) -> Result<&'static [&'static str]> {
    security::location(root, scope)?;
    let staged = real(stage, true)?;
    let mut count = 0;
    for (index, &member) in MEMBERS.iter().enumerate() {
        let folder = !matches!(member, CLI | GUI);
        let installed = real(&root.join(member), folder)?;
        let pending = staged && real(&stage.join(member), folder)?;
        match (installed, pending) {
            (true, false) if index == count => count += 1,
            (false, true) => {}
            _ => return Err(Failure::Existing),
        }
    }
    Ok(&MEMBERS[..count])
}

pub(super) fn resume_commit(stage: &Path, root: &Path, published: usize) -> Result {
    // A new interruption leaves a valid prefix for the next recovery.
    for member in &MEMBERS[published..] {
        move_member(stage, root, member)?;
    }
    Ok(())
}

pub(super) fn real(path: &Path, folder: bool) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta)
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                && (if folder {
                    meta.is_dir()
                } else {
                    meta.is_file()
                }) =>
        {
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        _ => Err(Failure::Location),
    }
}

pub fn verify_record(root: &Path, scope: Scope, id: &str) -> Result<State> {
    security::location(root, scope)?;
    if !real(&root.join("maintenance"), true)? || !real(&root.join(RECORD), false)? {
        return Err(Failure::Existing);
    }
    let state = Installation::read(root.to_owned())
        .map_err(|_| Failure::Existing)?
        .state;
    if state.scope != scope || state.install_id != id {
        return Err(Failure::Existing);
    }
    Ok(state)
}

pub fn rollback(root: &Path, scope: Scope, id: &str) -> Result {
    let stage = staging(root, id);
    let location = if real(&stage, true)? {
        stage
    } else {
        root.to_owned()
    };
    let state = verify_record(&location, scope, id)?;
    let install = Installation {
        root: location,
        state,
    };
    let inventory = Inventory::read(&install)?;
    inventory.remove()?;
    if install.root != root {
        let _ = fs::remove_dir(&install.root);
        if inventory.created {
            let _ = fs::remove_dir(root);
        }
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Retained {
    pub active: Active,
    pub files: Vec<String>,
}

impl Retained {
    pub fn supports(&self, entries: &Entries) -> bool {
        let prior = &self.active.entries;
        (!entries.web || prior.web)
            && (!entries.desktop || prior.desktop)
            && (!entries.tray || prior.tray)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Ownership {
    revision: String,
    pub created: bool,
    pub files: Vec<String>,
    pub previous: Option<Retained>,
}

impl Ownership {
    pub(super) fn read(receipts: &Path, state: &State) -> Result<Self> {
        let path = receipts.join(OWNED);
        if !real(&path, false)? {
            return Err(Failure::Existing);
        }
        let ownership: Self =
            serde_json::from_slice(&fs::read(path)?).map_err(|_| Failure::Existing)?;
        if ownership.revision != state.revision
            || ownership.files.is_empty()
            || ownership.previous.as_ref().is_some_and(|previous| {
                !previous.active.valid()
                    || previous.active.id == state.active.id
                    || previous.files.is_empty()
                    || super::numeric(&previous.active.version)
                        >= super::numeric(&state.active.version)
            })
        {
            return Err(Failure::Existing);
        }
        Ok(ownership)
    }
}

pub(super) fn available(file: &Path) -> Result {
    open_for_removal(file).map(drop)
}

fn open_for_removal(file: &Path) -> Result<fs::File> {
    OpenOptions::new()
        .access_mode(DELETE | FILE_WRITE_DATA)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(file)
        .map_err(|_| Failure::Busy)
}

pub(super) struct Removal {
    members: Vec<fs::File>,
    receipts: [fs::File; 2],
}

pub struct Inventory<'a> {
    root: &'a Path,
    created: bool,
    files: Vec<PathBuf>,
    directories: BTreeSet<PathBuf>,
    versions: Vec<PathBuf>,
}

impl<'a> Inventory<'a> {
    pub fn read(installation: &'a Installation) -> Result<Self> {
        Self::with_record(installation, &installation.root)
    }

    pub(super) fn with_record(installation: &'a Installation, receipts: &Path) -> Result<Self> {
        let root = &installation.root;
        let state = &installation.state;
        security::location(root, state.scope)?;
        if !real(&receipts.join("maintenance"), true)?
            || !real(&receipts.join(RECORD), false)?
            || !real(&receipts.join(OWNED), false)?
        {
            return Err(Failure::Existing);
        }
        let ownership = Ownership::read(receipts, state)?;
        let mut files = Vec::with_capacity(ownership.files.len() + 5);
        let mut versions = Vec::with_capacity(2);
        let mut add = |active: &Active, members: Vec<String>| -> Result {
            let version = root.join("versions").join(&active.id);
            for file in members {
                if !(file.starts_with("app/") || file.starts_with("runtime/"))
                    || file.contains(['\\', ':', '\0'])
                    || file
                        .split('/')
                        .any(|p| p.is_empty() || p.ends_with(['.', ' ']))
                {
                    return Err(Failure::Existing);
                }
                files.push(version.join(file));
            }
            files.push(version.join("catalog.json"));
            versions.push(version);
            Ok(())
        };
        add(&state.active, ownership.files)?;
        if let Some(previous) = ownership.previous {
            add(&previous.active, previous.files)?;
        }
        files.extend([GUI, CLI, "bin/ivoraige.exe", CHANNEL].map(|name| root.join(name)));
        let mut directories = BTreeSet::new();
        for file in &files {
            for dir in file.ancestors().skip(1).take_while(|p| *p != root) {
                if !directories.insert(dir.to_owned()) {
                    break;
                }
            }
        }
        for dir in &directories {
            real(dir, true)?;
        }
        Ok(Self {
            root,
            files,
            directories,
            created: ownership.created,
            versions,
        })
    }

    pub fn check(&self) -> Result {
        self.reserve().map(drop)
    }

    // DELETE access excludes new handles that deny deletion. The default
    // sharing mode still lets this process delete the files by name.
    pub(super) fn reserve(&self) -> Result<Removal> {
        let receipt = |name: &str| {
            let file = self.root.join(name);
            if !real(&file, false)? {
                return Err(Failure::Existing);
            }
            open_for_removal(&file)
        };
        let receipts = [receipt(OWNED)?, receipt(RECORD)?];
        let mut members = Vec::with_capacity(self.files.len());
        for file in &self.files {
            // Missing payloads and launchers are repairable.
            if real(file, false)? {
                members.push(open_for_removal(file)?);
            }
        }
        Ok(Removal { members, receipts })
    }

    pub(super) fn created(&self) -> bool {
        self.created
    }

    pub(super) fn retire(&self, keep: Option<&Self>) -> Result {
        let versions = self.root.join("versions");
        self.remove_members(
            |path| {
                path.starts_with(&versions)
                    && !keep
                        .is_some_and(|other| other.versions.iter().any(|dir| path.starts_with(dir)))
            },
            Vec::new(),
        )
    }

    fn remove_members(&self, include: impl Fn(&Path) -> bool, held: Vec<fs::File>) -> Result {
        for file in self.files.iter().filter(|file| include(file)) {
            if real(file, false)? {
                fs::remove_file(file)?;
            }
        }
        drop(held); // Finish pending deletions before removing parent directories.
        for dir in self.directories.iter().rev().filter(|dir| include(dir)) {
            let _ = fs::remove_dir(dir); // Fails safely on any unowned child.
        }
        Ok(())
    }

    pub fn remove(&self) -> Result {
        self.remove_locked(None, self.reserve()?)
    }

    pub(super) fn remove_locked(&self, guard: Option<fs::File>, held: Removal) -> Result {
        self.remove_members(|_| true, held.members)?;
        drop(guard);
        let gate = self.root.join("maintenance/use.lock");
        if real(&gate, false)? {
            fs::remove_file(gate)?;
        }
        fs::remove_file(self.root.join(OWNED))?;
        fs::remove_file(self.root.join(RECORD))?;
        drop(held.receipts);
        let _ = fs::remove_dir(self.root.join("maintenance"));
        if self.created {
            let _ = fs::remove_dir(self.root);
        }
        Ok(())
    }
}
