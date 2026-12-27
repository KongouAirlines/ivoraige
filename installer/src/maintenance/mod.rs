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

mod cache;
mod change;
mod files;
mod login;
mod security;
mod session;
#[cfg(test)]
mod tests;
mod webview;
mod windows;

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
    Newer = 19,
    Download = 20,
    WindowBusy = 21,
    HostBusy = 22,
    Channel = 23,
    Unavailable = 24,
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

#[derive(Clone, Copy, Debug, PartialEq)]
enum Payload {
    Online,
    Offline,
    Installed,
    Previous,
}

fn payload(action: &str, mode: &OsStr, active: Option<&str>) -> Result<Payload> {
    match (action, mode.to_str()) {
        ("reuse", Some("online")) if active == Some(VERSION) => Ok(Payload::Installed),
        ("reuse", _) => Err(Failure::Existing),
        ("restore", Some("online" | "offline")) => Ok(Payload::Previous),
        (_, Some("online")) => Ok(Payload::Online),
        (_, Some("offline")) => Ok(Payload::Offline),
        _ => Err(Failure::Arguments),
    }
}

struct Request<'a> {
    source: &'a Path,
    root: &'a Path,
    scope: Scope,
    payload: Payload,
    selection: Entries,
    runtime: bool,
    prior: Option<Installation>,
}

impl Request<'_> {
    fn begin(self) -> Result {
        let (id, created) = if let Some(current) = &self.prior {
            (
                current.state.install_id.clone(),
                files::Inventory::read(current)?.created(),
            )
        } else {
            (
                Uuid::new_v4().to_string(),
                files::empty_target(self.root, self.scope)?,
            )
        };
        let revision = Uuid::new_v4();
        let stage = files::staging(
            self.root,
            if self.prior.is_some() {
                revision.to_string()
            } else {
                id.clone()
            }
            .as_str(),
        );
        if fs::create_dir(&stage).is_err() {
            if self.prior.is_none() && created {
                let _ = fs::remove_dir(self.root);
            }
            return Err(Failure::Write);
        }
        let result = self.prepare(&stage, &id, revision, created);
        // Keep both receipts if interrupted after publication began. Never
        // discard recovery information on an ambiguous filesystem error.
        if result != Err(Failure::RequestConsent)
            && (self.prior.is_some() || result.is_err())
            && (self.prior.is_none() || change::pending(self.root) == Ok(false))
        {
            let _ = fs::remove_dir_all(&stage);
            if self.prior.is_none() && result.is_err() && created {
                let _ = fs::remove_dir(self.root);
            }
        }
        result
    }

    fn retain(&self) -> Result<Option<files::Retained>> {
        let Some(current) = &self.prior else {
            return Ok(None);
        };
        let ownership = files::Ownership::read(self.root, &current.state)?;
        if self.payload == Payload::Previous {
            return Ok(None);
        }
        if current.state.active.version == VERSION {
            return Ok(ownership.previous);
        }
        Ok(Some(files::Retained {
            active: current.state.active.clone(),
            files: ownership.files,
        }))
    }

    fn prepare(&self, stage: &Path, id: &str, revision: Uuid, created: bool) -> Result {
        let mut source = None;
        let mut version = VERSION.to_owned();
        if let Some(current) = &self.prior {
            if self.payload == Payload::Previous {
                let previous = files::Ownership::read(self.root, &current.state)?
                    .previous
                    .filter(|slot| slot.supports(&self.selection))
                    .ok_or(Failure::Unavailable)?;
                version = previous.active.version;
                source = Some(self.root.join("versions").join(previous.active.id));
            } else if current.state.active.version == VERSION {
                source = Some(self.root.join("versions").join(&current.state.active.id));
            }
        }
        let slot = format!("{}-{}", version, &revision.simple().to_string()[..12]);
        let target = stage.join("versions").join(&slot);
        fs::create_dir_all(&target)?;
        let mut program = if matches!(self.payload, Payload::Previous | Payload::Installed) {
            components::restore(
                self.source,
                source.as_deref().ok_or(Failure::Unavailable)?,
                &version,
                &self.selection,
                Some(&target),
            )
        } else {
            components::stage_from(
                self.source,
                self.payload == Payload::Offline,
                &self.selection,
                &target,
                source.as_deref(),
            )
        }
        .map_err(
            |error| match error.downcast_ref::<components::StageError>() {
                Some(components::StageError::Write) => Failure::Write,
                _ if self.payload == Payload::Previous => Failure::Unavailable,
                Some(components::StageError::NeedArchive) => Failure::Download,
                None => Failure::Payload,
            },
        )?;
        if self.payload == Payload::Previous {
            program.setup["holdVersion"] = VERSION.into();
        }
        if let Some(prior) = &self.prior {
            let path = self.root.join(files::CHANNEL);
            if files::real(&path, false)? {
                let pinned: serde_json::Value =
                    serde_json::from_slice(&fs::read(&path)?).map_err(|_| Failure::Existing)?;
                if pinned["channel"]["publicKey"] != program.setup["channel"]["publicKey"] {
                    return Err(Failure::Channel);
                }
                if self.payload != Payload::Previous
                    && prior.state.active.version == version
                    && let Some(hold) = pinned.get("holdVersion")
                {
                    program.setup["holdVersion"] = hold.clone();
                }
            } else if self.payload == Payload::Previous || prior.state.active.version != version {
                return Err(Failure::Channel);
            }
        }
        fs::write(target.join("catalog.json"), program.envelope.to_string())?;
        fs::create_dir(stage.join("bin"))?;
        for (src, dst) in [(GUI, GUI), (CLI, CLI), (CLI, "bin/ivoraige.exe")] {
            if fs::copy(self.source.join(src), stage.join(dst))? == 0 {
                return Err(Failure::Payload);
            }
        }
        let record = serde_json::json!({
            "product": "ivoraige", "format": 2, "scope": self.scope, "installId": id,
            "revision": revision.to_string(), "active": { "version": version, "id": slot, "entries": self.selection }
        });
        files::write_receipt(stage, &record, program.files, created, self.retain()?)?;
        fs::write(stage.join(files::CHANNEL), program.setup.to_string())?;
        let mut result = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(self.source.join("result.ini"))?;
        write!(
            result,
            "[Install]\r\nInstallId={id}\r\nRevision={revision}\r\nBefore={}\r\nCreated={}\r\nVersion={version}\r\n",
            self.prior
                .as_ref()
                .map_or("-", |i| i.state.revision.as_str()),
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
        self.publish(stage)
    }

    fn publish(&self, stage: &Path) -> Result {
        match &self.prior {
            Some(current) => change::replace(current, stage),
            // Inno records the identity outside the target before calling publish.
            None => Ok(()),
        }
    }

    fn resume(self, pending: &Pending) -> Result {
        if !self.selection.desktop || !self.runtime {
            return Err(Failure::Arguments);
        }
        if self.prior.as_ref().map(|i| i.state.revision.as_str()) != pending.before.as_deref() {
            return Err(Failure::Existing);
        }
        let stage = pending.stage(self.root);
        let state = files::verify_record(&stage, self.scope, &pending.id)?;
        if state.revision != pending.revision {
            return Err(Failure::Existing);
        }
        if self.selection != state.active.entries || state.active.version != VERSION {
            return Err(Failure::Existing);
        }
        let target = stage.join("versions").join(state.active.id);
        let dependency = components::webview2(self.source, self.payload == Payload::Offline)
            .and_then(|item| item.verify(self.source))
            .map_err(|_| Failure::Payload)?;
        webview::install(&dependency, &target, self.scope)?;
        self.publish(&stage)
    }
}

struct Pending {
    id: String,
    revision: String,
    before: Option<String>,
}

impl Pending {
    fn read(source: &Path) -> Result<Self> {
        let text = fs::read_to_string(source.join("result.ini"))?;
        let mut lines = text.lines();
        if lines.next() != Some("[Install]") {
            return Err(Failure::Arguments);
        }
        let mut field = |key: &str| {
            lines
                .next()
                .and_then(|s| s.strip_prefix(key))
                .ok_or(Failure::Arguments)
        };
        let id = install_id(OsStr::new(field("InstallId=")?))?;
        let revision = install_id(OsStr::new(field("Revision=")?))?;
        let before = match field("Before=")? {
            "-" => None,
            v => Some(install_id(OsStr::new(v))?),
        };
        Ok(Self {
            id,
            revision,
            before,
        })
    }

    fn stage(&self, root: &Path) -> std::path::PathBuf {
        files::staging(
            root,
            if self.before.is_some() {
                &self.revision
            } else {
                &self.id
            },
        )
    }

    fn finish(&self, root: &Path, scope: Scope, accept: bool) -> Result {
        if self.before.is_none() {
            if accept {
                return Err(Failure::Arguments);
            }
            return files::rollback(root, scope, &self.id);
        }
        let install = registered(root, scope, &self.id)?;
        if change::pending(root)? {
            return change::settle(&install, accept.then_some(&self.revision));
        }
        if accept || Some(&install.state.revision) != self.before.as_ref() {
            return Err(Failure::Existing);
        }
        let stage = self.stage(root);
        if files::real(&stage, true)? {
            let state = files::verify_record(&stage, scope, &self.id)?;
            if state.revision != self.revision {
                return Err(Failure::Existing);
            }
            let scratch = Installation { root: stage, state };
            files::Inventory::read(&scratch)?.remove()?;
            let _ = fs::remove_dir(&scratch.root);
        }
        Ok(())
    }
}

fn numeric(version: &str) -> Vec<u32> {
    // Both values have already passed the three-component record parser.
    version
        .split('.')
        .map(|v| v.parse().unwrap_or(u32::MAX))
        .collect()
}

fn inspect(source: &Path, root: &Path, scope: Scope, id: &OsStr, applied: &OsStr) -> Result {
    let id = install_id(id)?;
    let mut current = registered(root, scope, &id)?;
    security::location(root, scope)?;
    if change::pending(root)? {
        let witness = if applied == "-" {
            None
        } else {
            Some(install_id(applied)?)
        };
        change::settle(&current, witness.as_deref())?;
        current = registered(root, scope, &id)?;
    }
    change::reap(&current)?;
    let state = current.state;
    if numeric(&state.active.version) > numeric(VERSION) {
        return Err(Failure::Newer);
    }
    let saved = files::Ownership::read(root, &state)?.previous;
    let rollback = saved
        .as_ref()
        .filter(|saved| saved.supports(&state.active.entries))
        .map_or("", |saved| saved.active.version.as_str());
    let entries = state.active.entries;
    fs::write(
        source.join("existing.ini"),
        format!(
            "[Install]\r\nRevision={}\r\nVersion={}\r\nEntries={}{}{}\r\nRollback={rollback}\r\n",
            state.revision,
            state.active.version,
            u8::from(entries.web),
            u8::from(entries.desktop),
            u8::from(entries.tray)
        ),
    )?;
    Ok(())
}

// Inno supplies the original identity from its scope-specific registration
// intent. A folder alone cannot authorize recovery, even with valid receipts.
fn first(
    source: &Path,
    root: &Path,
    scope: Scope,
    id: &str,
    revision: &str,
    selection: &Entries,
    recover: bool,
) -> Result {
    let stage = files::staging(root, id);
    let published = if recover {
        files::published_prefix(&stage, root, scope)?
    } else {
        &[]
    };
    let base = |member: &str| {
        if published.contains(&member) {
            root
        } else {
            stage.as_path()
        }
    };
    let location = base("maintenance");
    let state = files::verify_record(location, scope, id)?;
    if state.revision != revision
        || state.active.version != VERSION
        || &state.active.entries != selection
    {
        return Err(Failure::Existing);
    }
    if recover {
        // Authenticate the installed program against this installer's trust
        // root, not the interrupted directory's own key or deletion list.
        let mut owned = files::Ownership::read(location, &state)?;
        if owned.previous.is_some() || !files::real(&location.join(files::CHANNEL), false)? {
            return Err(Failure::Existing);
        }
        let slot = base("versions").join("versions").join(state.active.id);
        let mut verified = components::restore(source, &slot, VERSION, selection, None)
            .map_err(|_| Failure::Existing)?;
        verified.files.sort_unstable();
        owned.files.sort_unstable();
        if verified.files != owned.files
            || fs::read(location.join(files::CHANNEL))? != verified.setup.to_string().as_bytes()
        {
            return Err(Failure::Existing);
        }
        for (src, file) in [
            (GUI, base(GUI).join(GUI)),
            (CLI, base(CLI).join(CLI)),
            (CLI, base("bin").join("bin/ivoraige.exe")),
        ] {
            if !files::real(&file, false)? || fs::read(file)? != fs::read(source.join(src))? {
                return Err(Failure::Existing);
            }
        }
        fs::write(
            source.join("result.ini"),
            format!(
                "[Install]\r\nInstallId={id}\r\nRevision={revision}\r\nCreated={}\r\n",
                u8::from(owned.created)
            ),
        )?;
        files::resume_commit(&stage, root, published.len())?;
    } else {
        files::commit(&stage, root)?;
    }
    let _ = fs::remove_dir(stage);
    Ok(())
}

fn install(source: &Path, action: &str, args: &[OsString]) -> Result {
    let [mode, directory, tail @ ..] = args else {
        return Err(Failure::Arguments);
    };
    let scope = scope(mode)?;
    let root = Path::new(directory);
    if matches!(action, "publish" | "recover") {
        let [id, revision, flags] = tail else {
            return Err(Failure::Arguments);
        };
        return first(
            source,
            root,
            scope,
            &install_id(id)?,
            &install_id(revision)?,
            &entries(flags)?,
            action == "recover",
        );
    }
    if action == "integration" {
        let [id, revision] = tail else {
            return Err(Failure::Arguments);
        };
        let install = registered(root, scope, &install_id(id)?)?;
        security::location(root, scope)?;
        if install.state.revision != install_id(revision)? || !change::pending(root)? {
            return Err(Failure::Existing);
        }
        fs::write(
            source.join("result.ini"),
            format!("[Install]\r\nVersion={}\r\n", install.state.active.version),
        )?;
        return Ok(());
    }
    if action == "inspect" {
        let [id, applied] = tail else {
            return Err(Failure::Arguments);
        };
        return inspect(source, root, scope, id, applied);
    }
    if matches!(action, "rollback" | "finalize") {
        let [id] = tail else {
            return Err(Failure::Arguments);
        };
        let pending = Pending::read(source)?;
        if pending.id != install_id(id)? {
            return Err(Failure::Existing);
        }
        return pending.finish(root, scope, action == "finalize");
    }
    let [mode, flags, runtime, identity @ ..] = tail else {
        return Err(Failure::Arguments);
    };
    let prior = match identity {
        [] if matches!(discover(scope), Ok(None)) => None,
        [id, revision] => {
            let current = registered(root, scope, &install_id(id)?)?;
            if current.state.revision != install_id(revision)? || change::pending(root)? {
                return Err(Failure::Existing);
            }
            if numeric(&current.state.active.version) > numeric(VERSION) {
                return Err(Failure::Newer);
            }
            Some(current)
        }
        _ => return Err(Failure::Existing),
    };
    let selection = entries(flags)?;
    if matches!(action, "update" | "restore") {
        let current = &prior.as_ref().ok_or(Failure::Existing)?.state.active;
        if selection != current.entries
            || (action == "update" && numeric(VERSION) <= numeric(&current.version))
        {
            return Err(Failure::Existing);
        }
    }
    let request = Request {
        source,
        payload: payload(
            action,
            mode,
            prior.as_ref().map(|i| i.state.active.version.as_str()),
        )?,
        prior,
        root,
        scope,
        selection,
        runtime: match runtime.to_str() {
            Some("1") => true,
            Some("0") => false,
            _ => return Err(Failure::Arguments),
        },
    };
    if action == "resume" {
        request.resume(&Pending::read(source)?)
    } else {
        request.begin()
    }
}

pub(super) fn run(exe: &Path, args: &[OsString]) -> Result {
    let directory = exe.parent().ok_or(Failure::Location)?;
    let (action, rest) = args.split_first().ok_or(Failure::Arguments)?;
    let action = action.to_str().ok_or(Failure::Arguments)?;
    if exe.file_name() == Some(OsStr::new("worker.exe"))
        && matches!(
            action,
            "install"
                | "reuse"
                | "update"
                | "restore"
                | "resume"
                | "rollback"
                | "inspect"
                | "finalize"
                | "integration"
                | "publish"
                | "recover"
        )
    {
        return install(directory, action, rest);
    }
    let root = directory.parent().ok_or(Failure::Location)?;
    if exe != root.join("maintenance").join(WORKER) {
        return Err(Failure::Arguments);
    }
    match (action, rest) {
        ("launch" | "launch-tray", [pid]) => {
            let pid = pid
                .to_str()
                .and_then(|v| v.parse::<u32>().ok())
                .filter(|p| *p != 0)
                .ok_or(Failure::Arguments)?;
            session::after_setup(pid)?;
            session::start(root, (action == "launch-tray").then_some("--tray-only"))
        }
        ("login-plan-add" | "login-plan-remove" | "login-apply", []) => login::plan(root, action),
        ("login-add", []) => session::start(root, Some("--setup-login")),
        ("login-check", []) => session::start(root, Some("--check-login")),
        ("login-remove", []) => session::start(root, Some("--remove-login")),
        ("discard-cache", [id]) => {
            let local = std::env::var_os("LOCALAPPDATA").ok_or(Failure::Location)?;
            cache::discard(Path::new(&local), id)
        }
        ("check" | "remove", [mode, path, id]) if Path::new(path) == root => {
            let install = registered(root, scope(mode)?, &install_id(id)?)?;
            change::reap(&install)?;
            if action == "remove" {
                change::remove(&install)?;
                // Cache cleanup is best effort, after program removal. Use
                // the same filtered user token as other personal actions.
                let argument = format!("discard-cache {}", install.state.install_id);
                let _ = session::run_normal(exe, Some(&argument));
                Ok(())
            } else {
                files::Inventory::read(&install)?;
                if change::pending(root)? {
                    return Err(Failure::Existing);
                }
                Ok(())
            }
        }
        _ => Err(Failure::Arguments),
    }
}
