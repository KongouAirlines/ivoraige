// SPDX-License-Identifier: MIT
//! GUI-only startup policy. No JavaScript runtime for icon-only requests.
use super::{Entries, Installation, Result, launch};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs,
    io::{ErrorKind, Read},
    mem::size_of_val,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    ptr::null_mut,
    sync::mpsc,
    time::Duration,
};
use windows_sys::Win32::System::{
    Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW},
    WindowsProgramming::GetUserNameW,
};

#[derive(Default)]
struct Request {
    login: bool,
    settings: bool,
    icon: bool,
    workbench: bool,
    data: Option<PathBuf>,
}

// Resolve known shell requests only. Leave diagnostics to windows-launch.mjs.
fn request(args: &[OsString]) -> Option<Request> {
    let mut request = Request::default();
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match arg.to_str()? {
            "--tray-only" if !request.icon && !request.workbench => request.icon = true,
            "--desktop" | "--web" if !request.icon && !request.workbench => {
                request.workbench = true
            }
            "--login" if !request.login => request.login = true,
            "--settings" if !request.settings => request.settings = true,
            "--data-dir" if request.data.is_none() => {
                let dir = PathBuf::from(args.next()?);
                if !dir.is_absolute() {
                    return None;
                }
                request.data = Some(dir);
            }
            _ => return None,
        }
    }
    (!(request.settings && (request.login || request.icon))).then_some(request)
}

// Match canonicalDirectory: resolve the longest existing directory prefix,
// preserving missing suffixes without creating anything on the user's disk.
fn canonical(path: &Path) -> Result<PathBuf> {
    let error = "Cannot resolve tray data directory";
    let absolute = std::path::absolute(path).map_err(|_| error)?;
    let mut path = absolute.as_path();
    let mut suffix = vec![];
    loop {
        match fs::canonicalize(path) {
            Ok(existing) if existing.is_dir() => {
                let mut dir = launch::ordinary_path(&existing);
                dir.extend(suffix.into_iter().rev());
                return Ok(dir);
            }
            Err(e)
                if e.kind() == ErrorKind::NotFound
                    && fs::symlink_metadata(path)
                        .is_err_and(|e| e.kind() == ErrorKind::NotFound) =>
            {
                suffix.push(path.file_name().ok_or(error)?);
                path = path.parent().ok_or(error)?;
            }
            _ => return Err(error),
        }
    }
}

// Same SHA-256 domain as src/host-notification.mjs. The tray's existing
// metadata-only probe supplies one case-sensitivity flag per parent.
fn shell_key(user: &str, dir: &Path, flags: &[u8]) -> Result<String> {
    let error = "Cannot verify directory case rules";
    let path = dir.to_str().ok_or(error)?;
    if path.as_bytes().get(1..3) != Some(b":\\") {
        return Err(error);
    }
    let mut identity = path[..3].to_lowercase();
    let mut flags = flags.iter();
    for part in path[3..].split('\\').filter(|name| !name.is_empty()) {
        if identity.len() > 3 {
            identity.push('\\');
        }
        match flags.next() {
            Some(b'1') => identity.push_str(part),
            Some(b'0') => identity.push_str(&part.to_lowercase()),
            _ => return Err(error),
        }
    }
    if flags.next().is_some() {
        return Err(error);
    }
    let digest = Sha256::new()
        .chain_update(user)
        .chain_update([0])
        .chain_update(identity);
    Ok(format!("{:x}", digest.finalize()))
}

fn domain(tray: &Path, path: &Path) -> Result<(PathBuf, String)> {
    let dir = canonical(path)?;
    let mut user = [0u16; 257]; // UNLEN + terminator
    let mut len = user.len() as u32;
    if unsafe { GetUserNameW(user.as_mut_ptr(), &mut len) } == 0 || len < 2 {
        return Err("Cannot determine Windows user");
    }
    let user = String::from_utf16(&user[..len as usize - 1]).map_err(|_| "Invalid Windows user")?;
    let probe = Command::new(tray)
        .arg("--probe-case")
        .arg(&dir)
        .creation_flags(launch::NO_WINDOW)
        .output()
        .map_err(|_| "Cannot start the installed tray")?;
    let flags = probe
        .stdout
        .strip_suffix(b"\n")
        .filter(|_| probe.status.success())
        .ok_or("Cannot verify tray directory case rules")?;
    let key = shell_key(&user, &dir, flags)?;
    Ok((dir, key))
}

fn preference(key: &str, name: &str) -> u32 {
    let key: Vec<_> = format!("Software\\ivoraige\\Tray\\{key}\0")
        .encode_utf16()
        .collect();
    let name: Vec<_> = name.encode_utf16().chain([0]).collect();
    let mut value = 0u32;
    let mut size = size_of_val(&value) as u32;
    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_DWORD,
            null_mut(),
            (&mut value as *mut u32).cast(),
            &mut size,
        )
    };
    if rc == 0 { value } else { 0 }
}

// Numeric values are the persisted tray/main.cpp Menu IDs (preferWeb, trayOnly).
fn workbench(entries: &Entries, request: &Request, view: u32) -> Option<&'static str> {
    // An unset StartupView (0) opens the workbench only on a manual launch.
    if request.icon || (request.login && view == 0) || (view == 13 && !request.settings) {
        return None;
    }
    if entries.desktop && (view != 12 || !entries.web) {
        return Some("desktop");
    }
    entries.web.then_some("web")
}

pub(super) const BASIC_FAILED: &str = "未能确认基础设置窗口已打开。请重试，或运行安装程序修复。";

fn ack_timeout(basic: bool) -> Duration {
    // A basic request waits for a visible settings window, not just the icon.
    Duration::from_secs(if basic { 10 } else { 5 })
}

fn launch_icon(mut command: Command, basic: bool) -> Result<i32> {
    let mut child = command
        .creation_flags(launch::NO_WINDOW)
        .env("IVORAIGE_TRAY_ACK", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Cannot start the installed tray")?;
    let pipe = child
        .stdout
        .take()
        .ok_or("Missing tray acknowledgment pipe")?;
    wait_for_ack(pipe, ack_timeout(basic))
}

fn wait_for_ack(mut pipe: impl Read + Send + 'static, timeout: Duration) -> Result<i32> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        const READY: &[u8] = b"tray-ready\n";
        let mut reply = [0; READY.len()];
        let _ = tx.send(pipe.read_exact(&mut reply).is_ok() && reply == READY);
    });
    match rx.recv_timeout(timeout) {
        Ok(true) => Ok(0),
        Ok(false) => Err("The tray could not register its icon"),
        Err(_) => Err("Timed out waiting for the tray icon"),
    }
}

// Maintenance owns the default data domain. Never accept a one-shot
// --data-dir override, fall through to Node or start a resident tray here.
pub(super) fn login_request(args: &[OsString]) -> Result<Option<&'static str>> {
    let modes = ["setup-login", "remove-login", "check-login"];
    for mode in modes {
        let option = format!("--{mode}");
        if args.iter().any(|arg| arg == option.as_str()) {
            return if args.len() == 1 {
                Ok(Some(mode))
            } else {
                Err("Unexpected login shortcut arguments")
            };
        }
    }
    Ok(None)
}

// After publication the interactive user still needs the retiring tray to
// remove their shortcut. Never search for a binary or take a path from JSON.
fn retiring_tray(install: &Installation, mode: &str) -> Option<Installation> {
    let current = &install.state;
    if mode != "remove-login" || current.active.entries.tray {
        return None;
    }
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Change {
        id: String,
        before: String,
        after: String,
    }
    #[derive(serde::Deserialize)]
    struct Owned {
        revision: String,
        files: Vec<String>,
    }
    // Reject a redirected receipt, staging directory or version subtree.
    let root = launch::ordinary_path(&fs::canonicalize(&install.root).ok()?);
    let local = |path: PathBuf| {
        (launch::ordinary_path(&fs::canonicalize(&path).ok()?) == path).then_some(path)
    };
    let journal = local(root.join("maintenance/change.json"))?;
    let change: Change = serde_json::from_slice(&fs::read(journal).ok()?).ok()?;
    if change.id != current.install_id
        || change.after != current.revision
        || change.before == change.after
    {
        return None;
    }
    let before = root.join(format!(".ivoraige-{}/before", current.revision));
    local(before.join("maintenance/installation.json"))?;
    let owned = local(before.join("maintenance/owned.json"))?;
    let state = Installation::read(before).ok()?.state;
    if state.install_id != change.id
        || state.revision != change.before
        || state.scope != current.scope
        || state.active.id == current.active.id
        || !state.active.entries.tray
    {
        return None;
    }
    let owned: Owned = serde_json::from_slice(&fs::read(owned).ok()?).ok()?;
    if owned.revision != state.revision || !owned.files.iter().any(|path| path == TRAY_FILE) {
        return None;
    }
    let tray = local(root.join("versions").join(&state.active.id).join(TRAY_FILE))?;
    tray.is_file().then(|| Installation {
        root: install.root.clone(),
        state,
    })
}

const TRAY_FILE: &str = "app/dist/tray/ivoraige-tray.exe";

pub(super) fn login_link(install: &Installation, mode: &'static str) -> Result<i32> {
    let retiring = retiring_tray(install, mode);
    let install = retiring.as_ref().unwrap_or(install);
    if !install.state.active.entries.tray {
        return Ok(i32::from(mode == "check-login"));
    }
    let data = launch::data_dir(None, std::env::var_os("LOCALAPPDATA"))?;
    let version = install.root.join("versions").join(&install.state.active.id);
    let app = version.join("app");
    let tray = version.join(TRAY_FILE);
    if mode == "remove-login" && !tray.is_file() {
        return Ok(0);
    }
    let (dir, key) = domain(&tray, &data)?;
    let mut command = Command::new(tray);
    launch::configure(&mut command, install, &app, &dir)?;
    set_icon_args(&mut command, &version, &dir, &key, mode);
    let status = command
        .creation_flags(launch::NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "Cannot start the login shortcut helper")?;
    if !status.success() {
        return Err("Cannot update the login shortcut");
    }
    Ok(0)
}

pub(super) fn dispatch(
    install: &Installation,
    data: &Path,
    args: &[OsString],
    node: &mut Command,
) -> Result<Option<i32>> {
    let entries = &install.state.active.entries;
    let Some(request) = request(args) else {
        return Ok(None);
    };
    if !entries.tray {
        return Ok(request.login.then_some(0));
    }
    if request.workbench {
        return Ok(None);
    }
    let version = install.root.join("versions").join(&install.state.active.id);
    let app = version.join("app");
    let tray = app.join("dist").join("tray").join("ivoraige-tray.exe");
    let basic = request.settings && !entries.web && !entries.desktop;
    let error = |reason| if basic { BASIC_FAILED } else { reason };
    let domain = domain(&tray, request.data.as_deref().unwrap_or(data));
    let (dir, key) = match domain {
        Ok(domain) => domain,
        Err(_) if !request.icon && (entries.web || entries.desktop) => {
            // An optional broken tray cannot prevent an explicit workbench launch.
            if request.login {
                return Err("Cannot start the installed tray at login");
            }
            return Ok(None);
        }
        Err(reason) => return Err(error(reason)),
    };
    if let Some(view) = workbench(entries, &request, preference(&key, "StartupView")) {
        node.env("IVORAIGE_STARTUP_VIEW", view);
        if view == "desktop" && !request.settings && preference(&key, "StartMinimized") != 0 {
            node.env("IVORAIGE_START_MINIMIZED", "1");
        }
        return Ok(None);
    }
    let mode = if basic {
        "basic"
    } else if request.icon {
        "run"
    } else if request.login {
        "login"
    } else {
        "manual"
    };
    let mut command = Command::new(tray);
    launch::configure(&mut command, install, &app, &dir).map_err(error)?;
    set_icon_args(&mut command, &version, &dir, &key, mode);
    if entries.desktop || entries.web {
        command.arg("--tray-only").arg("default");
    }
    launch_icon(command, basic).map(Some).map_err(error)
}

fn set_icon_args(command: &mut Command, version: &Path, dir: &Path, key: &str, mode: &str) {
    let app = version.join("app");
    command
        .current_dir(&app)
        .arg(version.join("runtime").join("node.exe"))
        .arg(app.join("tray").join("bridge.mjs"))
        .arg(dir)
        .arg("")
        .arg(key)
        .arg(mode);
}

fn failure(args: &[OsString], result: Result<i32>) -> Option<&'static str> {
    if matches!(result, Ok(0 | 13)) {
        return None;
    }
    let request = request(args)?;
    if request.icon || request.login {
        return None;
    }
    Some(match result {
        Err(BASIC_FAILED) => BASIC_FAILED,
        Ok(10) => "请安装或修复 Microsoft Edge WebView2 运行时，然后重试。",
        Ok(11) => "无法访问数据目录。请检查当前用户的目录权限。",
        Ok(12) => "尚未确认桌面窗口已打开。请稍后再试。",
        Ok(14) => "无法打开浏览器。请检查默认浏览器设置。",
        _ => "无法打开工作台。请检查是否已安装所选入口，或运行安装程序修复。",
    })
}

// Only an interactive window launch without a diagnostic stream may
// report a failure in a native dialog. Never prompt from a tray or login.
pub(super) fn report(args: &[OsString], result: Result<i32>) {
    use windows_sys::{
        Win32::{
            System::Console::{GetStdHandle, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE},
            UI::WindowsAndMessaging::{MB_ICONWARNING, MB_OK, MessageBoxW},
        },
        core::w,
    };
    let Some(message) = failure(args, result) else {
        return;
    };
    if [STD_OUTPUT_HANDLE, STD_ERROR_HANDLE]
        .into_iter()
        .any(|kind| !unsafe { GetStdHandle(kind) }.is_null())
    {
        return;
    }
    let text: Vec<_> = message.encode_utf16().chain([0]).collect();
    unsafe {
        MessageBoxW(
            null_mut(),
            text.as_ptr(),
            w!("ivoraige"),
            MB_OK | MB_ICONWARNING,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_domain_matches_node_for_unicode_and_case_sensitive_parents() {
        let dir = Path::new(r"D:\资料\MiXeD\Tools");
        assert_eq!(
            shell_key("用户", dir, b"010").unwrap(),
            "5571ba178aba6ae20980a943795387b2a6392d60888e40ccc7ee576f36a7e504"
        );
        assert_eq!(
            shell_key("用户", dir, b"000").unwrap(),
            "1aedd965e6989d95ef2fc3787ae572e86a468f26e25867ce9925efeb270e1ffb"
        );
        for flags in ["", "01", "0a0", "0100"] {
            assert!(shell_key("用户", dir, flags.as_bytes()).is_err());
        }
        let tmp = tempfile::tempdir().unwrap();
        let missing = tmp.path().join("数据").join("new");
        assert_eq!(
            canonical(&missing).unwrap(),
            launch::ordinary_path(&tmp.path().canonicalize().unwrap()).join("数据/new")
        );
        assert!(!missing.exists());
    }

    #[test]
    fn icon_arguments_match_the_trays_literal_bridge_path() {
        let mut command = Command::new("tray.exe");
        set_icon_args(
            &mut command,
            Path::new(r"D:\新版"),
            Path::new(r"D:\数据"),
            "key",
            "manual",
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_str().unwrap())
            .collect();
        assert_eq!(
            args,
            [
                r"D:\新版\runtime\node.exe",
                r"D:\新版\app\tray\bridge.mjs",
                r"D:\数据",
                "",
                "key",
                "manual"
            ]
        );
    }

    #[test]
    fn settings_needs_a_full_ack_and_distinguishes_workbench_failures() {
        assert_eq!(ack_timeout(true), Duration::from_secs(10));
        assert_eq!(ack_timeout(false), Duration::from_secs(5));
        assert_eq!(wait_for_ack(&b"tray-ready\n"[..], ack_timeout(true)), Ok(0));
        for reply in [&b""[..], b"tray-ready", b"tray-error\n"] {
            assert!(wait_for_ack(reply, ack_timeout(true)).is_err());
        }
        let (reader, writer) = std::io::pipe().unwrap();
        assert!(wait_for_ack(reader, Duration::ZERO).is_err());
        drop(writer);
        let args = ["--settings".into()];
        assert_eq!(failure(&args, Err(BASIC_FAILED)), Some(BASIC_FAILED));
        assert!(failure(&args, Ok(1)).unwrap().contains("工作台"));
    }

    #[test]
    fn only_tray_only_settings_report_a_native_start_failure() {
        let tmp = tempfile::tempdir().unwrap();
        let mut install = Installation {
            root: tmp.path().into(),
            state: serde_json::from_value(serde_json::json!({
                "product": "ivoraige", "format": 2, "scope": "user",
                "installId": "id", "revision": "revision",
                "active": { "id": "missing", "version": "0.1.0",
                    "entries": { "web": false, "desktop": false, "tray": true } }
            }))
            .unwrap(),
        };
        let mut node = Command::new("unused");
        let args = ["--settings".into()];
        assert_eq!(
            dispatch(&install, tmp.path(), &args, &mut node),
            Err(BASIC_FAILED)
        );
        assert_ne!(
            dispatch(&install, tmp.path(), &[], &mut node),
            Err(BASIC_FAILED)
        );
        install.state.active.entries.web = true;
        assert_eq!(dispatch(&install, tmp.path(), &args, &mut node), Ok(None));

        // An obsolete sign-in shortcut must not open Web after tray removal.
        install.state.active.entries.tray = false;
        assert_eq!(
            dispatch(&install, tmp.path(), &["--login".into()], &mut node),
            Ok(Some(0))
        );
    }

    #[test]
    fn login_shortcuts_are_private_single_argument_operations() {
        for (flag, enabled) in [
            ("--setup-login", "setup-login"),
            ("--remove-login", "remove-login"),
            ("--check-login", "check-login"),
        ] {
            let args = [flag.into()];
            assert_eq!(login_request(&args), Ok(Some(enabled)));
            assert!(request(&args).is_none());
            assert_eq!(failure(&args, Ok(1)), None);
            for extra in ["--tray-only", "--login", "--data-dir", "--web"] {
                assert!(login_request(&[flag.into(), extra.into()]).is_err());
                assert!(login_request(&[extra.into(), flag.into()]).is_err());
            }
        }
        assert_eq!(login_request(&["--login".into()]), Ok(None));
    }

    #[test]
    fn only_remove_login_can_use_the_same_installations_retiring_tray() {
        use serde_json::json;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let id = "ac1d05ef-732e-4071-a434-9aada462b031";
        let before = "087839cc-841b-4a15-b452-094201f45255";
        let after = "d35b57f5-d7b0-47e0-943a-c5b7a291394d";
        let old_slot = "0.1.0-087839cc841b";
        let next_slot = "0.1.0-d35b57f5d7b0";
        let prior = json!({
            "product":"ivoraige", "format":2, "scope":"machine", "installId":id,
            "revision":before, "active":{"id":old_slot,"version":"0.1.0",
                "entries":{"web":true,"desktop":false,"tray":true}}
        });
        let mut current = prior.clone();
        current["revision"] = json!(after);
        current["active"]["id"] = json!(next_slot);
        current["active"]["entries"]["tray"] = json!(false);
        let receipts = root.join(format!(".ivoraige-{after}/before/maintenance"));
        let record = receipts.join("installation.json");
        let owned = receipts.join("owned.json");
        let journal = root.join("maintenance/change.json");
        let tray = root.join("versions").join(old_slot).join(TRAY_FILE);
        fs::create_dir_all(&receipts).unwrap();
        fs::create_dir_all(root.join("maintenance")).unwrap();
        fs::create_dir_all(tray.parent().unwrap()).unwrap();
        let active = root.join("maintenance/installation.json");
        fs::write(active, current.to_string()).unwrap();
        fs::write(&record, prior.to_string()).unwrap();
        let inventory = |revision, file| {
            let value = json!({"revision":revision, "files":[file]});
            fs::write(&owned, value.to_string()).unwrap();
        };
        inventory(before, TRAY_FILE);
        let mut install = Installation::read(root.into()).unwrap();
        let select = |install: &Installation| retiring_tray(install, "remove-login");
        fs::write(&tray, b"fixture").unwrap();
        assert!(select(&install).is_none());
        let change = json!({"id":id,"before":before,"after":after});
        for (key, wrong) in [("id", before), ("before", id), ("after", id)] {
            let mut bad = change.clone();
            bad[key] = json!(wrong);
            fs::write(&journal, bad.to_string()).unwrap();
            assert!(select(&install).is_none());
        }
        fs::write(&journal, change.to_string()).unwrap();
        let previous = select(&install).unwrap();
        assert_eq!(previous.root, root);
        assert_eq!(previous.state.active.id, old_slot);
        assert_eq!(previous.state.revision, before);
        assert!(retiring_tray(&install, "setup-login").is_none());
        assert!(retiring_tray(&install, "check-login").is_none());
        install.state.active.entries.tray = true;
        assert!(select(&install).is_none());
        install.state.active.entries.tray = false;
        for (field, value) in [
            ("/scope", json!("user")),
            ("/installId", json!(after)),
            ("/revision", json!(id)),
            ("/active/id", json!(next_slot)),
            ("/active/entries/tray", json!(false)),
        ] {
            let mut bad = prior.clone();
            *bad.pointer_mut(field).unwrap() = value;
            fs::write(&record, bad.to_string()).unwrap();
            assert!(select(&install).is_none());
        }
        fs::write(&record, prior.to_string()).unwrap();
        inventory(before, "app/other.exe");
        assert!(select(&install).is_none());
        inventory(after, TRAY_FILE);
        assert!(select(&install).is_none());
        inventory(before, TRAY_FILE);
        fs::remove_file(tray).unwrap();
        assert!(select(&install).is_none());
    }

    #[test]
    fn silent_and_cancelled_requests_never_report_a_dialog() {
        for flag in ["--login", "--tray-only", "--tray-state", "--probe"] {
            assert_eq!(failure(&[flag.into()], Ok(1)), None);
            assert_eq!(failure(&[flag.into()], Err(BASIC_FAILED)), None);
        }
        assert_eq!(failure(&[], Ok(13)), None);
        assert_eq!(failure(&[], Ok(0)), None);
        for (code, reason) in [
            (10, "WebView2"),
            (11, "权限"),
            (12, "尚未确认"),
            (14, "浏览器"),
        ] {
            assert!(
                failure(&["--settings".into()], Ok(code))
                    .unwrap()
                    .contains(reason)
            );
        }
    }

    #[test]
    fn manual_and_sign_in_requests_respect_the_selected_startup_view() {
        let both = Entries {
            desktop: true,
            web: true,
            tray: true,
        };
        let normal = request(&[]).unwrap();
        assert_eq!(workbench(&both, &normal, 0), Some("desktop"));
        assert_eq!(workbench(&both, &normal, 12), Some("web"));
        assert_eq!(workbench(&both, &normal, 13), None);
        let login = request(&[
            "--login".into(),
            "--data-dir".into(),
            r"D:\中文 目录".into(),
        ])
        .unwrap();
        assert!(login.login);
        assert_eq!(workbench(&both, &login, 0), None);
        assert_eq!(workbench(&both, &login, 12), Some("web"));
        assert_eq!(workbench(&both, &login, 13), None);
        assert_eq!(workbench(&both, &login, 19), Some("desktop"));
        for (desktop, web, view) in [(true, false, "desktop"), (false, true, "web")] {
            let entries = Entries {
                desktop,
                web,
                tray: true,
            };
            assert_eq!(workbench(&entries, &login, 0), None);
            assert_eq!(workbench(&entries, &normal, 0), Some(view));
        }
        let icon = request(&["--tray-only".into()]).unwrap();
        assert_eq!(workbench(&both, &icon, 12), None);
        let settings = request(&["--settings".into()]).unwrap();
        assert_eq!(workbench(&both, &settings, 13), Some("desktop"));
        assert!(request(&["--settings".into(), "--tray-only".into()]).is_none());
        assert!(request(&["--data-dir".into(), "relative".into()]).is_none());
        for flag in ["--desktop", "--web"] {
            assert!(request(&[flag.into()]).unwrap().workbench);
        }
        assert!(request(&["other".into()]).is_none());
    }
}
