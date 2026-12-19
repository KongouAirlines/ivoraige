// SPDX-License-Identifier: MIT
#![cfg_attr(windows, windows_subsystem = "windows")]
mod active;
mod basic;
mod basic_window;
mod client_config;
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

fn tray_command(kit: &Path) -> Result<Command> {
    let active::Active {
        root,
        data,
        receipt,
    } = active::read(kit)?;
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
    let app = root.join("app");
    let mut command = child(&root.join("ivoraige-tray.exe"));
    command
        .current_dir(&root)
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
        .arg(key);
    Ok(command)
}

// This short-lived tray mode reads or commits shell-owned settings. It
// creates no icon, Node process, host, WebView or resident renderer.
fn startup_options(kit: &Path, apply: Option<(bool, bool)>) -> Result<(bool, bool)> {
    let args = match apply {
        None => ["options", "", "default"],
        Some((host, login)) => [
            "save-options",
            if login { "on" } else { "off" },
            if host { "on" } else { "off" },
        ],
    };
    let output = tray_command(kit)?
        .args(args)
        .stdout(Stdio::piped())
        .output()?;
    if !output.status.success()
        || output.stdout.len() != 2
        || !output.stdout.iter().all(|b| matches!(b, b'0' | b'1'))
    {
        return Err("Startup settings unavailable".into());
    }
    Ok((output.stdout[0] == b'1', output.stdout[1] == b'1'))
}

fn launch(kit: &Path, source: &str) -> Result<()> {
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
    // The resident tray must not keep a caller's pipes alive after this launcher exits.
    let mode = if source == "manual" && (!intent.is_empty() || host != "default") {
        "launch"
    } else {
        source
    };
    #[cfg(windows)]
    detach_pipes()?;
    let mut process = tray_command(kit)?.args([mode, intent, host]).spawn()?;
    if mode == "smoke" {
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

// Keep intent independent of row numbers. An empty local pass and a
// reordered online pass are both normal during maintenance.
#[derive(Default)]
struct Catalog {
    rows: Vec<Value>,
    revision: Value,
    wanted: Value,
}

impl Catalog {
    fn refresh(
        &mut self,
        record: &Value,
        available: Option<&Vec<Value>>,
        media_variant: Option<&str>,
    ) -> bool {
        let changed = self.revision != record["revision"];
        if changed || available.is_none() {
            self.revision = record["revision"].clone();
            self.wanted = record["active"]["variant"].clone();
        }
        if let Some(rows) = available {
            self.rows = rows.clone();
        }
        self.rows
            .retain(|row| row["missing"] != true && !row["variant"].is_null());
        if self.wanted.is_null() && available.is_some() {
            // The signed medium describes intent even when a required file
            // is missing. A later network result never replaces a choice.
            if let Some(name) = media_variant.or_else(|| {
                ["desktop", "web", "core"].into_iter().find(|id| {
                    self.rows
                        .iter()
                        .any(|row| row["variant"] == *id && row["download"] == 0)
                })
            }) {
                self.wanted = json!(name);
            }
        }
        if self.wanted.is_null() && !self.rows.is_empty() {
            self.rows.insert(0, json!({ "placeholder": true }));
        }
        if !self.wanted.is_null() && !self.rows.iter().any(|r| r["variant"] == self.wanted) {
            self.rows
                .push(json!({ "variant": self.wanted, "missing": true }));
        }
        changed || available.is_none()
    }

    fn index(&self) -> i32 {
        self.rows
            .iter()
            .position(|r| r["variant"] == self.wanted)
            .map_or(-1, |i| i as i32)
    }

    fn selection(&self, index: i32, mineru: bool) -> Option<&Value> {
        self.rows.get(index as usize).filter(|row| {
            !self.wanted.is_null()
                && row["variant"] == self.wanted
                && row["missing"] != true
                && (!mineru || !row["mineru"].is_null())
        })
    }
}

fn download_label(ui: &Setup, bytes: &Value) -> SharedString {
    let size = bytes.as_u64().unwrap_or_default() as f64;
    let text = label(ui, "Download", "需下载");
    if size > 0. && size < 104858. {
        format!("{text}  {} B", size as u64).into()
    } else {
        format!("{text}  {:.1} MiB", size / 1048576.).into()
    }
}

fn estimate(ui: &Setup, catalog: &Catalog) {
    let index = ui.get_selected();
    let item = catalog.selection(index, ui.get_mineru());
    ui.set_can_apply(item.is_some());
    ui.set_tray_selected(catalog.wanted == "core");
    if catalog.wanted.is_null() {
        ui.set_estimate(label(ui, "Choose to continue", "请选择安装组合"));
        ui.set_can_mineru(false);
        return;
    }
    ui.set_can_mineru(catalog.selection(index, true).is_some());
    let Some(item) = item else {
        ui.set_estimate(label(ui, "Selection unavailable", "所选组件不齐"));
        return;
    };
    let entry = if ui.get_mineru() {
        &item["mineru"]
    } else {
        item
    };
    ui.set_estimate(download_label(ui, &entry["download"]));
}

fn set_choices(ui: &Setup, catalog: &Catalog) {
    let labels: Vec<SharedString> = catalog
        .rows
        .iter()
        .map(|row| {
            if row["placeholder"] == true {
                return label(
                    ui,
                    "Choose a workbench or tray only",
                    "请选择工作台或仅托盘",
                );
            }
            let title = match row["variant"].as_str() {
                Some("desktop") => label(ui, "Desktop · recommended", "桌面工作台 · 推荐"),
                Some("web") => label(ui, "Web workbench", "Web 工作台"),
                _ => label(ui, "Tray only", "仅托盘"),
            };
            let source = if row["missing"] == true {
                label(ui, "Unavailable", "介质缺少此组件")
            } else if row["download"] == 0 {
                label(ui, "Included", "已内置")
            } else {
                let amount = if ui.get_mineru() && !row["mineru"].is_null() {
                    &row["mineru"]["download"]
                } else {
                    &row["download"]
                };
                download_label(ui, amount)
            };
            format!("{title}     /     {source}").into()
        })
        .collect();
    ui.set_variants(slint::ModelRc::new(slint::VecModel::from(labels)));
    ui.set_selected(catalog.index());
}

fn render(ui: &Setup, result: Value, catalog: &mut Catalog) {
    let record = &result["installed"];
    let active = &record["active"];
    let reset = catalog.refresh(
        record,
        result["available"].as_array(),
        result["mediaVariant"].as_str(),
    );
    ui.set_installed(!active.is_null());
    ui.set_variant(active["variant"].as_str().unwrap_or("").into());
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
        if reset {
            ui.set_mineru(active["mineru"].as_bool().unwrap_or(false));
            ui.set_mcp(active["mcp"].as_bool().unwrap_or(false));
        }
    }
    set_choices(ui, catalog);
    if let Some(rows) = result["available"].as_array() {
        ui.set_message(if !catalog.wanted.is_null() && catalog.selection(ui.get_selected(), false).is_none() {
            label(ui, "Selected files are missing. Check the media, refresh or choose another option.",
                "所选组合缺少文件。请补齐安装介质后刷新，或改选其他组合。")
        } else if rows.is_empty() {
            label(
                ui,
                "Select media and refresh. Rollback and removal work offline.",
                "请填写安装介质目录并刷新。回退与卸载可离线操作。",
            )
        } else if result["online"] == true {
            label(
                ui,
                "Only the selected files will be downloaded after confirmation.",
                "确认安装后只下载所选组合需要的文件。",
            )
        } else {
            label(
                ui,
                "Offline · select complete local components to apply.",
                "离线 · 选齐本地可用组件后才能应用。",
            )
        });
    } else {
        ui.set_message(if result["removed"] == true {
            label(
                ui,
                "Removed. Your data is safe.",
                "程序已卸载，用户数据已保留。",
            )
        } else {
            label(
                ui,
                "You can open ivoraige now or later.",
                "可以立即打开，也可以稍后从安装目录启动。",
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
        } else if error.contains("catalog changed") {
            label(
                ui,
                "Version or download size changed. Refresh and confirm again.",
                "版本或下载量已变化，请刷新后重新确认。",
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

fn bind_selection(ui: &Setup, rows: &Rc<RefCell<Catalog>>) {
    let weak = ui.as_weak();
    let catalog = rows.clone();
    let choice = rows.clone();
    let view = ui.as_weak();
    ui.on_choose(move |index| {
        if let Some(ui) = view.upgrade() {
            if ui.get_busy() && !ui.get_listing() {
                return;
            }
            let mut catalog = choice.borrow_mut();
            if let Some(row) = catalog.rows.get(index as usize) {
                let missing = row["missing"] == true;
                catalog.wanted = row["variant"].clone();
                ui.set_failed(false);
                ui.set_message(if missing {
                    label(
                        &ui,
                        "Check the media and refresh, or choose another option.",
                        "请补齐介质后刷新，或改选其他组合。",
                    )
                } else {
                    "".into()
                });
            }
            estimate(&ui, &catalog);
        }
    });
    ui.on_recalculate(move || {
        if let Some(ui) = weak.upgrade() {
            set_choices(&ui, &catalog.borrow());
            estimate(&ui, &catalog.borrow());
        }
    });
}

fn installed_kit(ui: &Setup, catalog: &Catalog) -> Result<PathBuf> {
    let dir = PathBuf::from(ui.get_destination().to_string());
    if digest(&env::current_exe()?)? != digest(&dir.join("ivoraige-setup.exe"))?
        || active::read(&dir)?.receipt["revision"] != catalog.revision
    {
        return Err("Setup mismatch".into());
    }
    Ok(dir)
}

type Startup = Option<(bool, bool)>;

fn load_options(ui: &Setup, options: Startup) {
    ui.set_options_ready(options.is_some());
    if let Some((host, login)) = options {
        ui.set_start_host(host);
        ui.set_start_login(login);
    }
}

fn finish_setup(ui: &Setup, catalog: &Catalog, original: &mut Startup, open: bool) -> Result<()> {
    if !open && (ui.get_opening() || original.is_none()) {
        ui.hide()?;
        return Ok(());
    }
    let dir = installed_kit(ui, catalog)?;
    if let Some(previous) = *original {
        let next = (ui.get_start_host(), ui.get_start_login());
        if next != previous {
            let current = startup_options(&dir, None)?;
            if current != previous {
                *original = Some(current);
                load_options(ui, *original);
                return Err("Startup settings changed".into());
            }
            if startup_options(&dir, Some(next))? != next {
                return Err("Startup settings unavailable".into());
            }
            *original = Some(next);
        }
    }
    if !open {
        ui.hide()?;
        return Ok(());
    }
    let intent = if ui.get_finished() {
        match ui.get_variant().as_str() {
            "desktop" => "--desktop",
            "web" => "--web",
            _ => "",
        }
    } else {
        ""
    };
    // Explicit buttons override the view for this invocation only. A
    // maintenance window's generic Open retains the user's saved choice.
    let mode = if intent.is_empty() {
        "manual"
    } else {
        "launch"
    };
    tray_command(&dir)?
        .args([mode, intent, "default"])
        .spawn()?;
    ui.set_failed(false);
    ui.set_opening(true);
    Ok(())
}

fn bind_finish(ui: &Setup, rows: &Rc<RefCell<Catalog>>, options: &Rc<RefCell<Startup>>) {
    let weak = ui.as_weak();
    let catalog = rows.clone();
    ui.on_client_config(move || {
        let Some(ui) = weak.upgrade() else {
            return SharedString::default();
        };
        installed_kit(&ui, &catalog.borrow())
            .and_then(|dir| client_config::configuration(&dir))
            .unwrap_or_default()
    });
    let bind = |open| {
        let weak = ui.as_weak();
        let rows = rows.clone();
        let options = options.clone();
        move || {
            let Some(ui) = weak.upgrade() else { return };
            if let Err(err) = finish_setup(&ui, &rows.borrow(), &mut options.borrow_mut(), open) {
                ui.set_failed(true);
                ui.set_message(if err.to_string().starts_with("Startup settings") {
                    label(
                        &ui,
                        "Check startup options and retry, or close and change them from the tray.",
                        "请核对启动选项后重试，或关闭窗口后从托盘更改。",
                    )
                } else {
                    label(
                        &ui,
                        "Unable to open this installation. Reopen setup to check or repair it.",
                        "无法打开当前安装。请重新打开维护程序检查或修复。",
                    )
                });
            }
        }
    };
    ui.on_open_program(bind(true));
    ui.on_later(bind(false));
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
    let rows = Rc::new(RefCell::new(Catalog::default()));
    let startup = Rc::new(RefCell::new(None));
    bind_finish(&ui, &rows, &startup);
    bind_selection(&ui, &rows);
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
        let variant = catalog.borrow().selection(ui.get_selected(), ui.get_mineru())
            .map(|r|r["variant"].clone()).unwrap_or(Value::Null);
        if (name == "install" || name == "modify") && variant.is_null() { return; }
        let mut request = json!({"action": name, "scope": if ui.get_machine() {"machine"} else {"user"},
            "destination": ui.get_destination().to_string(), "bundle": ui.get_media().to_string(),
            "dataDir": ui.get_data().to_string(), "online": name != "list",
            "selection":{"variant":variant,"mineru":ui.get_mineru(),"mcp":ui.get_mcp()}});
        if name == "install" || name == "modify" {
            if let Some(row) = catalog.borrow().selection(ui.get_selected(), ui.get_mineru()) {
                let plan = if ui.get_mineru() { &row["mineru"] } else { row };
                request["quote"] = json!({"version":row["version"], "download":plan["download"]});
            }
        }
        ui.set_busy(true);
        ui.set_opening(false);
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
                ui.set_listing(!done);
                if done {
                    ui.set_busy(false);
                }
                match result {
                    Ok(value) => {
                        if value["retired"].is_string() {
                            let _ = slint::quit_event_loop();
                        }
                        render(&ui, value, &mut rows.borrow_mut());
                        if matches!(action.as_str(), "install" | "modify" | "rollback")
                            && ui.get_installed()
                        {
                            ui.set_finished(true);
                            if ui.get_variant() == "core" {
                                let state = installed_kit(&ui, &rows.borrow())
                                    .and_then(|kit| startup_options(&kit, None))
                                    .ok();
                                load_options(&ui, state);
                                *startup.borrow_mut() = state;
                            }
                        }
                        if done && smoke {
                            *complete.borrow_mut() =
                                rows.borrow().rows.iter().any(|r| r["missing"] != true);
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
        Some("--basic-settings") => {
            let first = match args.next().as_deref().and_then(|v| v.to_str()) {
                None => false,
                Some("--first") => true,
                _ => return Err("Invalid settings arguments".into()),
            };
            if args.next().is_some() {
                return Err("Invalid settings arguments".into());
            }
            basic::run(kit, first)
        }
        Some("--launch") => launch(&kit, "manual"),
        Some("--login") => launch(&kit, "login"),
        Some("--smoke") => launch(&kit, "smoke"),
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

#[cfg(test)]
mod tests {
    use super::*;
    use slint::Model;
    use slint::platform::{
        self, Platform, PlatformError, WindowAdapter,
        software_renderer::{MinimalSoftwareWindow, RepaintBufferType},
    };

    pub(super) struct Headless;
    impl Platform for Headless {
        fn create_window_adapter(
            &self,
        ) -> std::result::Result<Rc<dyn WindowAdapter>, PlatformError> {
            Ok(MinimalSoftwareWindow::new(RepaintBufferType::ReusedBuffer))
        }
    }

    #[test]
    fn media_and_manual_intent_are_independent_of_catalog_order() {
        platform::set_platform(Box::new(Headless)).unwrap();
        let ui = Setup::new().unwrap();
        let catalog = Rc::new(RefCell::new(Catalog::default()));
        bind_selection(&ui, &catalog);
        let core = json!({"variant":"core","download":0});
        let web = json!({"variant":"web","download":0});
        let desktop = json!({"variant":"desktop","download":0});
        let online = json!({"variant":"desktop","download":1048576});
        let show = |rows: Value| render(&ui, json!({"available":rows}), &mut catalog.borrow_mut());
        let check = |variant: &str| {
            let catalog = catalog.borrow();
            assert_eq!(
                catalog.selection(ui.get_selected(), false).unwrap()["variant"],
                variant
            );
        };
        for (rows, expected) in [
            (json!([web, core, desktop]), "desktop"),
            (json!([core, web]), "web"),
            (json!([core]), "core"),
        ] {
            *catalog.borrow_mut() = Catalog::default();
            show(rows);
            check(expected);
            assert_eq!(ui.get_tray_selected(), expected == "core");
            assert!(!ui.get_mineru() && !ui.get_mcp());
        }
        *catalog.borrow_mut() = Catalog::default();
        show(json!([web, core]));
        show(json!([online, core, web]));
        check("web");
        ui.set_busy(true);
        ui.set_listing(true);
        ui.set_selected(1);
        ui.invoke_choose(1);
        ui.set_listing(false);
        ui.set_busy(false);
        ui.set_en(true);
        show(json!([desktop, web, core]));
        check("core");
        show(json!([desktop, web]));
        assert!(!ui.get_can_apply());
        assert!(ui.get_message().contains("missing"));
        show(json!([web, core]));
        check("core");

        *catalog.borrow_mut() = Catalog::default();
        show(json!([online,{"variant":"core","download":57}]));
        assert!(!ui.get_can_apply());
        assert!(ui.get_variants().row_data(1).unwrap().contains("1.0 MiB"));
        assert!(ui.get_variants().row_data(2).unwrap().contains("57 B"));
        ui.set_selected(2);
        ui.invoke_choose(2);
        check("core");
        show(json!([desktop, core]));
        check("core");

        *catalog.borrow_mut() = Catalog::default();
        render(
            &ui,
            json!({"mediaVariant":"desktop","available":[core]}),
            &mut catalog.borrow_mut(),
        );
        assert_eq!(catalog.borrow().wanted, "desktop");
        assert!(!ui.get_can_apply());
        render(
            &ui,
            json!({"installed":{"revision":"r","active":{"variant":"web"}}}),
            &mut catalog.borrow_mut(),
        );
        assert_eq!(ui.get_variant(), "web");
        assert!(ui.get_installed());
        load_options(&ui, Some((false, true)));
        assert!(!ui.get_start_host() && ui.get_start_login());
    }

    #[test]
    fn refresh_preserves_the_installed_selection_until_explicitly_changed() {
        platform::set_platform(Box::new(Headless)).unwrap();
        for extras in [false, true] {
            let ui = Setup::new().unwrap();
            let catalog = Rc::new(RefCell::new(Catalog::default()));
            bind_selection(&ui, &catalog);
            let record = json!({"revision":"one","active":{"variant":"desktop","mineru":extras,"mcp":extras}});
            let core = json!({"variant":"core","download":0});
            let desktop = json!({"variant":"desktop","download":0,"mineru":{"download":0}});
            let refresh = |rows: Value| {
                render(
                    &ui,
                    json!({"installed":record,"available":rows}),
                    &mut catalog.borrow_mut(),
                );
            };
            let selected = || {
                ui.get_variants()
                    .row_data(ui.get_selected() as usize)
                    .unwrap()
            };
            for rows in [json!([]), json!([core])] {
                refresh(rows);
                assert!(selected().contains("桌面工作台"));
                assert!(selected().contains("介质缺少"));
                assert!(!ui.get_can_apply());
                assert!(catalog.borrow().selection(0, false).is_none());
            }
            refresh(json!([core,{"variant":"desktop"}]));
            assert_eq!(ui.get_can_apply(), !extras);
            for rows in [json!([core, desktop]), json!([desktop, core])] {
                refresh(rows);
                assert!(selected().contains("桌面工作台"));
                assert!(selected().contains("已内置"));
                assert_eq!(ui.get_mineru(), extras);
                assert_eq!(ui.get_mcp(), extras);
                assert!(ui.get_can_apply());
            }
            // Only a deliberate change can select the smaller installation.
            ui.set_selected(1);
            ui.invoke_choose(1);
            assert_eq!(ui.get_can_apply(), !extras);
            ui.set_mineru(false);
            ui.set_mcp(false);
            ui.invoke_recalculate();
            refresh(json!([core, desktop]));
            assert!(selected().contains("仅托盘"));
            assert!(ui.get_can_apply());
            assert!(!ui.get_mineru() && !ui.get_mcp());
            // A new receipt supersedes the previous request.
            render(
                &ui,
                json!({"installed":{"revision":"two","active":{"variant":"web"}}}),
                &mut catalog.borrow_mut(),
            );
            assert!(selected().contains("Web"));
            assert!(!ui.get_can_apply());
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires a desktop kit built from this checkout"]
    fn refresh_installed_desktop_from_real_media() -> Result<()> {
        platform::set_platform(Box::new(Headless)).unwrap();
        let kit =
            std::path::absolute(env::var_os("IVORAIGE_TEST_KIT").ok_or("Set IVORAIGE_TEST_KIT")?)?;
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let program = root.join("program");
        let data = root.join("data");
        let profile = root.join("profile");
        fs::create_dir(&data)?;
        fs::create_dir(&profile)?;
        let media = kit.join("media");
        let request = root.join("request.json");
        let invoke = |dir: &Path, action: &str, bundle: &Path| -> Result<Value> {
            let payload = json!({"action":action,"scope":"user","destination":program,"dataDir":data,
                "online":false,"bundle":bundle,"selection":{"variant":"desktop","mineru":true,"mcp":true}});
            fs::write(&request, serde_json::to_vec(&payload)?)?;
            let mut cmd = child(&dir.join("ivoraige-setup.exe"));
            cmd.env_clear().current_dir(root);
            for key in ["SystemRoot", "WINDIR", "ProgramFiles"] {
                cmd.env(key, env::var_os(key).ok_or(key)?);
            }
            for key in ["USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
                cmd.env(key, &profile);
            }
            let output = cmd
                .env("TEMP", root)
                .env("TMP", root)
                .env(
                    "PATH",
                    PathBuf::from(env::var_os("SystemRoot").unwrap()).join("System32"),
                )
                .env("IVORAIGE_HOST_REGISTRY_ROOT", root.join("registry"))
                .env("IVORAIGE_DATA_DIR", &data)
                .arg("--request")
                .arg(&request)
                .output()?;
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            Ok(serde_json::from_slice(&output.stdout)?)
        };
        let mut inventories = vec![(media.clone(), "desktop")];
        if kit.join("fixtures/alternate").exists() {
            inventories.push((kit.join("fixtures/web"), "web"));
            inventories.push((kit.join("fixtures/core"), "core"));
        }
        for (path, expected) in inventories {
            let fresh = Setup::new()?;
            let mut initial = Catalog::default();
            render(&fresh, invoke(&kit, "list", &path)?, &mut initial);
            assert_eq!(
                initial.selection(fresh.get_selected(), false).unwrap()["variant"],
                expected
            );
            assert_eq!(fresh.get_tray_selected(), expected == "core");
            assert!(fresh.get_can_apply());
            assert!(!fresh.get_mineru() && !fresh.get_mcp() && !program.exists());
            println!("Fresh offline selection {expected}");
        }
        invoke(&kit, "install", &media)?;
        let receipt = program.join("installation.json");
        let before = digest(&receipt)?;
        let ui = Setup::new()?;
        let mut catalog = Catalog::default();
        for (path, ready) in [(program.join("media"), false), (media, true)] {
            render(&ui, invoke(&program, "list", &path)?, &mut catalog);
            let choice = ui
                .get_variants()
                .row_data(ui.get_selected() as usize)
                .unwrap();
            println!(
                "{choice} MCP={} MinerU={} Apply={}",
                ui.get_mcp(),
                ui.get_mineru(),
                ui.get_can_apply()
            );
            assert!(choice.contains("桌面工作台"));
            assert!(ui.get_mineru() && ui.get_mcp());
            assert_eq!(ui.get_can_apply(), ready);
        }
        assert_eq!(digest(&receipt)?, before);
        let config = client_config::configuration(&program)?;
        let parsed: Value = serde_json::from_str(config.as_str())?;
        let server = &parsed["mcpServers"]["ivoraige"];
        assert_eq!(server["command"], json!(program.join("ivoraige-cli.exe")));
        assert_eq!(
            server["args"],
            json!([
                "mcp",
                "--stdio",
                "--store",
                data.join("store.sqlite"),
                "--registry-root",
                PathBuf::from(
                    env::var_os("IVORAIGE_HOST_REGISTRY_ROOT")
                        .or_else(|| env::var_os("LOCALAPPDATA"))
                        .unwrap()
                )
            ])
        );
        Ok(())
    }
}
