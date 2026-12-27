// SPDX-License-Identifier: MIT
//! The engine owns Windows integration and its installed uninstaller. Only
//! this worker publishes the program files and their installation record.
use super::components;
use ivoraige_setup::{Entries, Installation, Scope, discover};
use std::{
    ffi::{OsStr, OsString},
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};
use uuid::Uuid;

mod files;
mod security;
mod session;
#[cfg(test)]
mod tests;
mod webview;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const GUI: &str = "ivoraige.exe";
const CLI: &str = "ivoraige-cli.exe";
const WORKER: &str = "ivoraige-maintenance.exe";

#[derive(Debug, PartialEq)]
#[repr(i32)]
pub(super) enum Failure {
    Arguments = 2,
    Location = 10,
    Existing = 11,
    Payload = 12,
    MissingRuntime = 13,
    Runtime = 14,
    Write = 15,
    Busy = 16,
    RequestConsent = 17,
    Session = 18,
}
type Result<T = ()> = std::result::Result<T, Failure>;

impl From<std::io::Error> for Failure {
    fn from(_: std::io::Error) -> Self {
        Self::Write
    }
}

fn scope(value: &OsStr) -> Result<Scope> {
    match value.to_str() {
        Some("user") => Ok(Scope::User),
        Some("machine") => Ok(Scope::Machine),
        _ => Err(Failure::Arguments),
    }
}

fn entries(value: &OsStr) -> Result<Entries> {
    let Some(
        [
            web @ (b'0' | b'1'),
            desktop @ (b'0' | b'1'),
            tray @ (b'0' | b'1'),
        ],
    ) = value.to_str().map(str::as_bytes)
    else {
        return Err(Failure::Arguments);
    };
    Ok(Entries {
        web: *web == b'1',
        desktop: *desktop == b'1',
        tray: *tray == b'1',
    })
}

fn install_id(text: &OsStr) -> Result<String> {
    let value = text.to_str().ok_or(Failure::Arguments)?;
    if Uuid::parse_str(value).is_ok_and(|uuid| uuid.to_string() == value) {
        return Ok(value.to_owned());
    }
    Err(Failure::Arguments)
}

fn registered(root: &Path, scope: Scope, id: &str) -> Result<Installation> {
    let installation = discover(scope)
        .map_err(|_| Failure::Existing)?
        .ok_or(Failure::Existing)?;
    if installation.state.install_id != id || installation.root != root {
        return Err(Failure::Existing);
    }
    Ok(installation)
}

struct Request<'a> {
    source: &'a Path,
    root: &'a Path,
    scope: Scope,
    offline: bool,
    selection: Entries,
    runtime: bool,
}

impl Request<'_> {
    fn begin(self) -> Result {
        let created = files::empty_target(self.root, self.scope)?;
        let id = Uuid::new_v4().to_string();
        let stage = files::staging(self.root, &id);
        if fs::create_dir(&stage).is_err() {
            if created {
                let _ = fs::remove_dir(self.root);
            }
            return Err(Failure::Write);
        }
        let result = self.prepare(&stage, &id, created);
        // The one nonterminal response keeps a private, unregistered tree
        // while the wizard requests permission to install the shared runtime.
        if result != Err(Failure::RequestConsent) {
            let _ = fs::remove_dir_all(&stage);
            if result.is_err() && created {
                let _ = fs::remove_dir(self.root);
            }
        }
        result
    }

    fn prepare(&self, stage: &Path, id: &str, created: bool) -> Result {
        let revision = Uuid::new_v4();
        let slot = format!("{}-{}", VERSION, &revision.simple().to_string()[..12]);
        let target = stage.join("versions").join(&slot);
        fs::create_dir_all(&target)?;
        let program = components::stage(self.source, self.offline, &self.selection, &target)
            .map_err(|_| Failure::Payload)?;
        fs::create_dir(stage.join("bin"))?;
        for (src, dst) in [(GUI, GUI), (CLI, CLI), (CLI, "bin/ivoraige.exe")] {
            if fs::copy(self.source.join(src), stage.join(dst))? == 0 {
                return Err(Failure::Payload);
            }
        }
        let record = serde_json::json!({
            "product": "ivoraige", "format": 2, "scope": self.scope, "installId": id,
            "revision": revision.to_string(), "active": { "version": VERSION, "id": slot, "entries": self.selection }
        });
        files::write_receipt(stage, &record, program.files, created)?;
        let mut result = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(self.source.join("result.ini"))?;
        write!(
            result,
            "[Install]\r\nInstallId={id}\r\nCreated={}\r\n",
            u8::from(created)
        )?;
        drop(result);
        if self.selection.desktop && !webview::available(&target, self.scope)? {
            return if self.runtime && program.webview2.is_some() {
                Err(Failure::RequestConsent)
            } else {
                Err(Failure::MissingRuntime)
            };
        }
        files::commit(stage, self.root)
    }

    fn resume(self, id: &str) -> Result {
        if !self.selection.desktop || !self.runtime {
            return Err(Failure::Arguments);
        }
        let stage = files::staging(self.root, id);
        let state = files::verify_record(&stage, self.scope, id)?;
        if self.selection != state.active.entries || state.active.version != VERSION {
            return Err(Failure::Existing);
        }
        let target = stage.join("versions").join(state.active.id);
        let dependency = components::webview2(self.source, self.offline)
            .and_then(|item| item.verify(self.source))
            .map_err(|_| Failure::Payload)?;
        webview::install(&dependency, &target, self.scope)?;
        files::commit(&stage, self.root)?;
        let _ = fs::remove_dir(&stage);
        Ok(())
    }
}

fn pending(source: &Path) -> Result<String> {
    let text = fs::read_to_string(source.join("result.ini"))?;
    let value = text
        .strip_prefix("[Install]\r\nInstallId=")
        .and_then(|s| {
            s.strip_suffix("\r\nCreated=0\r\n")
                .or_else(|| s.strip_suffix("\r\nCreated=1\r\n"))
        })
        .ok_or(Failure::Arguments)?;
    install_id(OsStr::new(value))
}

fn install(source: &Path, action: &str, args: &[OsString]) -> Result {
    let [mode, directory, tail @ ..] = args else {
        return Err(Failure::Arguments);
    };
    let scope = scope(mode)?;
    let root = Path::new(directory);
    if action == "rollback" {
        let [id] = tail else {
            return Err(Failure::Arguments);
        };
        let id = install_id(id)?;
        if pending(source)? != id {
            return Err(Failure::Existing);
        }
        return files::rollback(root, scope, &id);
    }
    if !matches!(discover(scope), Ok(None)) {
        return Err(Failure::Existing);
    }
    let [mode, flags, runtime] = tail else {
        return Err(Failure::Arguments);
    };
    let request = Request {
        source,
        root,
        scope,
        selection: entries(flags)?,
        offline: match mode.to_str() {
            Some("online") => false,
            Some("offline") => true,
            _ => return Err(Failure::Arguments),
        },
        runtime: match runtime.to_str() {
            Some("1") => true,
            Some("0") => false,
            _ => return Err(Failure::Arguments),
        },
    };
    if action == "resume" {
        request.resume(&pending(source)?)
    } else {
        request.begin()
    }
}

pub(super) fn run(exe: &Path, args: &[OsString]) -> Result {
    let directory = exe.parent().ok_or(Failure::Location)?;
    let (action, rest) = args.split_first().ok_or(Failure::Arguments)?;
    let action = action.to_str().ok_or(Failure::Arguments)?;
    if exe.file_name() == Some(OsStr::new("worker.exe"))
        && matches!(action, "install" | "resume" | "rollback")
    {
        return install(directory, action, rest);
    }
    let root = directory.parent().ok_or(Failure::Location)?;
    if exe != root.join("maintenance").join(WORKER) {
        return Err(Failure::Arguments);
    }
    match (action, rest) {
        ("launch", [pid]) => {
            let pid = pid
                .to_str()
                .and_then(|v| v.parse::<u32>().ok())
                .filter(|p| *p != 0)
                .ok_or(Failure::Arguments)?;
            session::after_setup(pid)?;
            session::start(root, None)
        }
        ("login-add", []) => session::start(root, Some("--setup-login")),
        ("check" | "remove", [mode, path, id]) if Path::new(path) == root => {
            let install = registered(root, scope(mode)?, &install_id(id)?)?;
            let files = files::Inventory::read(&install)?;
            files.check()?;
            if action == "remove" {
                if install.state.active.entries.tray {
                    session::start(root, Some("--remove-login"))?;
                }
                files.remove()?;
            }
            Ok(())
        }
        _ => Err(Failure::Arguments),
    }
}
