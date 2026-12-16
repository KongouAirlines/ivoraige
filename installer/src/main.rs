// SPDX-License-Identifier: MIT
#![cfg_attr(windows, windows_subsystem = "windows")]
mod window;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use slint::{ComponentHandle, SharedString};
use std::{
    cell::RefCell,
    env, fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    rc::Rc,
    sync::OnceLock,
    thread,
};
use window::Setup;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
fn child(path: &Path) -> Command {
    let mut c = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c.env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_COMPILE_CACHE");
    c
}

fn digest(file: &Path) -> Result<String> {
    let mut h = Sha256::new();
    std::io::copy(&mut fs::File::open(file)?, &mut h)?;
    Ok(format!("{:x}", h.finalize()))
}

// The public key and bootstrap file digests are fixed when building this
// executable. Media never supplies the verifier or the Node used to run it.
fn verify_kit(root: &Path) -> Result<Value> {
    static VERIFIED: OnceLock<Value> = OnceLock::new();
    if let Some(config) = VERIFIED.get() {
        return Ok(config.clone());
    }
    let raw = fs::read(root.join("setup.json"))?;
    let hash = format!("{:x}", Sha256::digest(&raw));
    if Some(hash.as_str()) != option_env!("IVORAIGE_SETUP_SHA") {
        return Err("Configuration mismatch".into());
    }
    let config: Value = serde_json::from_slice(&raw)?;
    for (path, expected) in config["files"].as_object().ok_or("Missing bootstrap")? {
        if digest(&root.join(path))? != expected.as_str().ok_or("Missing digest")? {
            return Err("Bootstrap integrity failure".into());
        }
    }
    let _ = VERIFIED.set(config.clone());
    Ok(config)
}

fn execute(
    kit: &Path,
    mut request: Value,
    cancel: &Path,
    progress: impl Fn(String),
) -> Result<Value> {
    let config = verify_kit(kit)?;
    let scratch = tempfile::tempdir()?;
    let mut worker = kit.to_path_buf();
    if request["action"] == "uninstall" && kit.join("installation.json").is_file() {
        // The loaded addon and runtime must be outside the tree being retired.
        worker = scratch.path().to_path_buf();
        for file in config["files"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .chain(["setup.json"])
        {
            let destination = worker.join(file);
            fs::create_dir_all(destination.parent().unwrap())?;
            fs::copy(kit.join(file), destination)?;
        }
    }
    let file = scratch.path().join("request.json");
    if !request.is_object() {
        return Err("Invalid request".into());
    }
    request["cancel"] = json!(cancel);
    request["selfRemoval"] = if worker != kit {
        json!(kit)
    } else {
        Value::Null
    };
    fs::write(&file, serde_json::to_vec(&request)?)?;
    let mut process = child(&worker.join("tools/node.exe"))
        .arg(worker.join("tools/src/controller.mjs"))
        .arg(file)
        .current_dir(scratch.path())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut result = None;
    for line in BufReader::new(process.stdout.take().unwrap()).lines() {
        let value: Value = serde_json::from_str(&line?)?;
        if let Some(name) = value["progress"].as_str() {
            progress(name.to_owned());
        } else {
            result = Some(value);
        }
    }
    let status = process.wait()?;
    let result = result.ok_or("Setup worker unavailable")?;
    if !status.success() {
        return Err(format!(
            "{} {}",
            result["code"].as_str().unwrap_or(""),
            result["error"].as_str().unwrap_or("Setup failed")
        )
        .into());
    }
    if let Some(path) = result["retired"].as_str() {
        // No shell, no privilege escalation. The worker can remove only an
        // identical setup image in an otherwise empty retired directory.
        let retired = Path::new(path);
        let helper = tempfile::Builder::new()
            .prefix("ivoraige-finish-")
            .suffix(".exe")
            .tempfile()?
            .into_temp_path()
            .keep()?;
        fs::copy(retired.join("ivoraige-setup.exe"), &helper)?;
        child(&helper)
            .arg("--finish-retired")
            .arg(retired)
            .current_dir(env::temp_dir())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
    }
    Ok(result)
}

fn finish_retired(path: &Path) -> Result<()> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Missing target")?;
    let id = name
        .strip_prefix(".ivoraige-retired-")
        .ok_or("Invalid retirement")?;
    if id.len() != 36
        || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || fs::symlink_metadata(path)?.file_type().is_symlink()
        || fs::read_dir(path)?.count() != 1
    {
        return Err("Invalid retirement".into());
    }
    let file = path.join("ivoraige-setup.exe");
    if !fs::symlink_metadata(&file)?.is_file() || digest(&file)? != digest(&env::current_exe()?)? {
        return Err("Unexpected image".into());
    }
    for _ in 0..150 {
        if fs::remove_file(&file).is_ok() {
            fs::remove_dir(path)?;
            return Ok(());
        }
        thread::sleep(std::time::Duration::from_millis(100));
    }
    Err("Setup is still open".into())
}

// Stdio::null changes the child's standard streams, but CreateProcess can
// still inherit the original pipe handles. This short-lived launch mode
// spawns only the tray. Leave the caller's own handles untouched.
#[cfg(windows)]
fn detach_pipes() -> Result<()> {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetStdHandle(kind: u32) -> *mut c_void;
        fn GetFileType(handle: *mut c_void) -> u32;
        fn SetHandleInformation(handle: *mut c_void, mask: u32, flags: u32) -> i32;
    }
    const FILE_TYPE_PIPE: u32 = 3;
    const HANDLE_FLAG_INHERIT: u32 = 1;
    for kind in [-10_i32, -11, -12] {
        // SAFETY: the OS owns these standard handle values. We only query
        // their type and clear the inheritance flag in our process.
        unsafe {
            let handle = GetStdHandle(kind as u32);
            if GetFileType(handle) == FILE_TYPE_PIPE
                && SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) == 0
            {
                return Err(std::io::Error::last_os_error().into());
            }
        }
    }
    Ok(())
}

fn launch(kit: &Path, smoke: bool) -> Result<()> {
    let receipt: Value = serde_json::from_slice(&fs::read(kit.join("installation.json"))?)?;
    let id = receipt["active"]["id"].as_str().ok_or("Missing release")?;
    if id.len() != 44
        || !id.starts_with("release-")
        || !id[8..].bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
    {
        return Err("Invalid release".into());
    }
    // Direct native entry. Loading Node here just to find the active release
    // would defeat the user's tray-only and auto-update preferences.
    let root = kit.join(id);
    let data = if let Some(path) = receipt["dataDir"].as_str() {
        PathBuf::from(path)
    } else {
        PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("No local profile")?).join("ivoraige")
    };
    let key = if let Some(key) = receipt["key"].as_str() {
        key.to_owned()
    } else {
        let user = env::var("USERNAME")?;
        format!(
            "{:x}",
            Sha256::digest(format!(
                "{}\0{}",
                user,
                data.to_string_lossy().to_lowercase()
            ))
        )
    };
    let mut intent = "";
    let mut host = "default";
    for option in env::args().skip(2) {
        match option.as_str() {
            "--tray-only" => intent = "--tray-only",
            "--desktop" => intent = "--desktop",
            "--web" => intent = "--web",
            "--no-host" => host = "off",
            "--host" => host = "on",
            _ => return Err("Unknown launch option".into()),
        }
    }
    let app = root.join("app");
    #[cfg(windows)]
    detach_pipes()?;
    let mut process = child(&root.join("ivoraige-tray.exe"))
        .current_dir(&root)
        // The resident tray must not keep a caller's pipes alive after this
        // launcher exits. The revision is a wake-up hint, never authority.
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env(
            "IVORAIGE_INSTALL_REVISION",
            receipt["revision"].as_str().ok_or("Missing revision")?,
        )
        .env("IVORAIGE_APP_ROOT", &app)
        .arg(root.join("node.exe"))
        .arg(app.join("tray").join("bridge.mjs"))
        .arg(data)
        .arg(app.join("dist").join("native").join("ivoraige-desktop.exe"))
        .arg(key)
        .args([if smoke { "smoke" } else { "launch" }, intent, host])
        .spawn()?;
    if smoke {
        for _ in 0..200 {
            if let Some(status) = process.try_wait()? {
                if status.success() {
                    return Ok(());
                }
                return Err("Tray smoke failed".into());
            }
            thread::sleep(std::time::Duration::from_millis(100));
        }
        return Err("Tray smoke timed out".into());
    }
    Ok(())
}

fn default_dir(machine: bool) -> PathBuf {
    let base = if machine {
        "ProgramFiles"
    } else {
        "LOCALAPPDATA"
    };
    PathBuf::from(env::var_os(base).unwrap_or_default()).join("ivoraige-program")
}

fn label(ui: &Setup, en: &str, zh: &str) -> SharedString {
    if ui.get_en() { en.into() } else { zh.into() }
}

fn estimate(ui: &Setup, catalog: &[Value]) {
    let Some(item) = catalog.get(ui.get_selected() as usize) else {
        ui.set_can_mineru(false);
        ui.set_estimate("".into());
        return;
    };
    ui.set_can_mineru(!item["mineru"].is_null());
    if !ui.get_can_mineru() {
        ui.set_mineru(false);
    }
    let entry = if ui.get_mineru() {
        &item["mineru"]
    } else {
        item
    };
    let size = entry["download"].as_u64().unwrap_or(0) as f64 / 1048576.0;
    let text = label(ui, "Download", "需下载");
    ui.set_estimate(format!("{text}  {size:.1} MiB").into());
}

fn render(ui: &Setup, result: Value, catalog: &mut Vec<Value>, initial: bool) {
    let record = &result["installed"];
    let active = &record["active"];
    ui.set_installed(!active.is_null());
    ui.set_can_restore(!record["previous"].is_null());
    if ui.get_installed() {
        ui.set_current(
            format!(
                "{}   ·   {}   ·   Node {}",
                active["version"].as_str().unwrap_or(""),
                active["variant"].as_str().unwrap_or(""),
                active["runtime"].as_str().unwrap_or("")
            )
            .into(),
        );
        ui.set_machine(record["scope"] == "machine");
        ui.set_data(record["dataDir"].as_str().unwrap_or("").into());
        if initial || result["available"].is_null() {
            ui.set_mineru(active["mineru"].as_bool().unwrap_or(false));
            ui.set_mcp(active["mcp"].as_bool().unwrap_or(false));
        }
    }
    if let Some(rows) = result["available"].as_array() {
        let desired = if initial && ui.get_installed() {
            active["variant"].clone()
        } else {
            catalog
                .get(ui.get_selected() as usize)
                .map(|v| v["variant"].clone())
                .unwrap_or(json!("core"))
        };
        *catalog = rows.clone();
        let labels: Vec<SharedString> = rows
            .iter()
            .map(|row| {
                let title = match row["variant"].as_str() {
                    Some("desktop") => label(ui, "Desktop · recommended", "桌面工作台 · 推荐"),
                    Some("web") => label(ui, "Web workbench", "Web 工作台"),
                    _ => label(ui, "Tray only", "仅托盘"),
                };
                let source = if row["download"] == 0 {
                    label(ui, "Included", "已内置")
                } else {
                    label(ui, "Online", "需下载")
                };
                format!("{title}     /     {source}").into()
            })
            .collect();
        ui.set_variants(slint::ModelRc::new(slint::VecModel::from(labels)));
        ui.set_selected(
            rows.iter()
                .position(|r| r["variant"] == desired)
                .map_or(-1, |i| i as i32),
        );
        ui.set_message(if rows.is_empty() {
            label(
                ui,
                "Select media and refresh. Rollback and removal work offline.",
                "请填写安装介质目录并刷新。回退与卸载可离线操作。",
            )
        } else if result["online"] == true {
            label(
                ui,
                "Included components are listed first.",
                "内置组件优先显示。",
            )
        } else {
            label(
                ui,
                "Offline · only complete local choices are shown.",
                "离线 · 仅显示本地能装齐的组合。",
            )
        });
    } else {
        if let Some(idx) = catalog
            .iter()
            .position(|r| r["variant"] == active["variant"])
        {
            ui.set_selected(idx as i32);
        }
        ui.set_message(if result["removed"] == true {
            label(
                ui,
                "Removed. Your data is safe.",
                "程序已卸载，用户数据已保留。",
            )
        } else {
            label(
                ui,
                "Ready. Launch using ivoraige.cmd.",
                "操作完成，使用程序目录中的 ivoraige.cmd 启动。",
            )
        });
    }
    estimate(ui, catalog);
}

fn failure(ui: &Setup, error: &str) {
    ui.set_failed(true);
    ui.set_message(
        if ["EACCES", "EPERM", "Program Files", "os error 5"]
            .iter()
            .any(|s| error.contains(s))
        {
            label(
                ui,
                "Permission denied. Choose current user or a writable folder.",
                "权限不足，请改选仅当前用户或可写目录。",
            )
        } else if error.contains("Cancelled") {
            label(
                ui,
                "Cancelled. The previous version is unchanged.",
                "已取消，原版本未改变。",
            )
        } else if error.contains("maintenance")
            || error.contains("domain-")
            || error.contains("owner-")
        {
            label(
                ui,
                "Close the app and host, then check the data directory and retry.",
                "请退出工作台、托盘和后台，检查数据目录后重试。",
            )
        } else if error.contains("Unrecognized") {
            label(
                ui,
                "Move unrelated files out of the program folder first.",
                "程序目录中有额外文件。请先移出无关文件，再卸载。",
            )
        } else {
            label(
                ui,
                "Cannot apply this selection. Check the media and location, then retry.",
                "操作未完成，请核对介质、安装位置和所选组件后重试。",
            )
        },
    );
}

fn graphical(kit: PathBuf, smoke: bool) -> Result<()> {
    let ui = Setup::new()?;
    let temp = tempfile::tempdir()?;
    let cancel_file = temp.path().join("cancel");
    let installed = kit.join("installation.json").is_file();
    ui.set_destination(
        if installed {
            kit.clone()
        } else {
            default_dir(false)
        }
        .to_string_lossy()
        .as_ref()
        .into(),
    );
    ui.set_media(kit.join("media").to_string_lossy().as_ref().into());
    let default_data =
        PathBuf::from(env::var_os("LOCALAPPDATA").unwrap_or_default()).join("ivoraige");
    ui.set_data(default_data.to_string_lossy().as_ref().into());
    let rows = Rc::new(RefCell::new(Vec::<Value>::new()));
    let weak = ui.as_weak();
    let catalog = rows.clone();
    let opener = ui.as_weak();
    ui.on_open_program(move || {
        if let Some(ui) = opener.upgrade() {
            let exe = PathBuf::from(ui.get_destination().to_string()).join("ivoraige-setup.exe");
            let trusted = env::current_exe().ok().and_then(|p| digest(&p).ok());
            if trusted.is_none() || trusted != digest(&exe).ok() {
                failure(&ui, "Setup mismatch");
                return;
            }
            if let Err(err) = child(&exe).arg("--launch").spawn() {
                failure(&ui, &err.to_string());
            }
        }
    });
    ui.on_recalculate(move || {
        if let Some(ui) = weak.upgrade() {
            estimate(&ui, &catalog.borrow());
        }
    });
    let weak = ui.as_weak();
    ui.on_switch_scope(move || {
        let Some(ui) = weak.upgrade() else { return };
        ui.set_destination(
            default_dir(ui.get_machine())
                .to_string_lossy()
                .as_ref()
                .into(),
        );
        ui.set_data(if ui.get_machine() {
            "".into()
        } else {
            default_data.to_string_lossy().as_ref().into()
        });
    });
    let flag = cancel_file.clone();
    let weak = ui.as_weak();
    ui.on_cancel(move || {
        let _ = fs::write(&flag, b"cancel");
        if let Some(ui) = weak.upgrade() {
            ui.set_message(label(
                &ui,
                "Cancelling at the next safe point…",
                "将在下一处安全位置取消…",
            ));
        }
    });
    let weak = ui.as_weak();
    ui.window().on_close_requested(move || {
        if let Some(ui) = weak.upgrade() {
            if ui.get_busy() {
                ui.invoke_cancel();
                return slint::CloseRequestResponse::KeepWindowShown;
            }
        }
        slint::CloseRequestResponse::HideWindow
    });
    let weak = ui.as_weak();
    let catalog = rows.clone();
    let smoke_result = Rc::new(RefCell::new(false));
    let complete = smoke_result.clone();
    // Deliver results on Slint's thread. Never keep a UI object on the worker.
    let (tx, rx) = std::sync::mpsc::channel::<(String, std::result::Result<Value, String>)>();
    ui.on_execute(move |action| {
        let Some(ui) = weak.upgrade() else { return };
        if ui.get_busy() { return; }
        let _ = fs::remove_file(&cancel_file);
        let cancel = cancel_file.clone();
        let name = action.to_string();
        let variant = catalog.borrow().get(ui.get_selected() as usize)
            .map(|r|r["variant"].clone()).unwrap_or(Value::Null);
        let mut request = json!({"action": name, "scope": if ui.get_machine() {"machine"} else {"user"},
            "destination": ui.get_destination().to_string(), "bundle": ui.get_media().to_string(),
            "dataDir": ui.get_data().to_string(), "online": name != "list",
            "selection":{"variant":variant,"mineru":ui.get_mineru(),"mcp":ui.get_mcp()}});
        ui.set_busy(true);
        ui.set_failed(false);
        ui.set_message(label(&ui,"Checking installation…","正在检查安装内容…"));
        let kit = kit.clone();
        let sender = tx.clone();
        thread::spawn(move || {
            let progress = |step| { let _ = sender.send(("progress".into(), Ok(json!(step)))); };
            if name == "list" {
                if let Ok(local) = execute(&kit,request.clone(),&cancel,progress) {
                    let _ = sender.send(("local".into(), Ok(local)));
                }
                request["online"] = json!(true);
            }
            let result = execute(&kit,request,&cancel,progress).map_err(|e|e.to_string());
            let _ = sender.send((name,result));
        });
    });
    let timer = slint::Timer::default();
    let weak = ui.as_weak();
    timer.start(
        slint::TimerMode::Repeated,
        std::time::Duration::from_millis(100),
        move || {
            let Some(ui) = weak.upgrade() else { return };
            while let Ok((action, result)) = rx.try_recv() {
                if action == "progress" {
                    if let Ok(name) = result {
                        let prefix = label(&ui, "Preparing", "正在准备");
                        ui.set_message(format!("{prefix}  {}", name.as_str().unwrap_or("")).into());
                    }
                    continue;
                }
                let done = action != "local";
                if done {
                    ui.set_busy(false);
                }
                match result {
                    Ok(value) => {
                        if value["retired"].is_string() {
                            let _ = slint::quit_event_loop();
                        }
                        let initial = !ui.get_installed();
                        render(&ui, value, &mut rows.borrow_mut(), initial);
                        if done && smoke {
                            *complete.borrow_mut() = !rows.borrow().is_empty();
                        }
                    }
                    Err(error) => failure(&ui, &error),
                }
                if done && smoke {
                    let _ = slint::quit_event_loop();
                }
            }
        },
    );
    ui.invoke_execute("list".into());
    ui.run()?;
    if smoke && !*smoke_result.borrow() {
        return Err("UI catalog did not load".into());
    }
    Ok(())
}

fn run() -> Result<()> {
    let kit = env::current_exe()?.parent().unwrap().to_path_buf();
    let mut args = env::args_os().skip(1);
    match args.next().as_deref().and_then(|v| v.to_str()) {
        Some("--request") => {
            let request =
                serde_json::from_slice(&fs::read(args.next().ok_or("Missing request")?)?)?;
            let temp = tempfile::tempdir()?;
            let result = execute(&kit, request, &temp.path().join("cancel"), |_| {})?;
            println!("{result}");
            Ok(())
        }
        Some("--finish-retired") => {
            finish_retired(Path::new(&args.next().ok_or("Missing target")?))
        }
        Some("--launch") => launch(&kit, false),
        Some("--smoke") => launch(&kit, true),
        Some("--ui-smoke") => graphical(kit, true),
        None => graphical(kit, false),
        _ => Err("Invalid setup arguments".into()),
    }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("{}", json!({"error":error.to_string()}));
        std::process::exit(1);
    }
}
