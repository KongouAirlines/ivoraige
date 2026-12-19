// SPDX-License-Identifier: MIT
use super::{
    Result, active, basic_window::BasicSettings as Ui, child, startup_options, tray_command,
};
use serde_json::{Value, json};
use slint::{ComponentHandle, SharedString};
use std::{
    cell::RefCell,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

type Stop = Arc<AtomicBool>;

fn installed(kit: &Path) -> Result<active::Active> {
    let slot = active::read(kit)?;
    if slot.receipt["active"]["variant"] != "core" {
        return Err("Open settings in the installed workbench".into());
    }
    Ok(slot)
}

fn status(slot: &active::Active) -> Result<String> {
    let result = child(&slot.root.join("ivoraige-tray.exe"))
        .arg("--probe-status")
        .arg(&slot.data)
        .stdin(Stdio::null())
        .output()?;
    if !result.status.success() {
        return Err("Observation failed".into());
    }
    let stdout = String::from_utf8(result.stdout)?;
    Ok(stdout
        .split_whitespace()
        .next()
        .unwrap_or("unknown")
        .to_owned())
}

fn node(slot: &active::Active) -> Result<std::process::Command> {
    let app = slot.root.join("app");
    let mut cmd = child(&slot.root.join("node.exe"));
    cmd.current_dir(&app)
        .env("IVORAIGE_APP_ROOT", &app)
        .env(
            "IVORAIGE_INSTALL_REVISION",
            slot.receipt["revision"]
                .as_str()
                .ok_or("Missing revision")?,
        )
        .env("IVORAIGE_DATA_DIR", &slot.data)
        .env_remove("IVORAIGE_STORE")
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}

// Retain a lookup ID even if the short-lived client is stopped between
// sending the request and receiving its receipt. Ignore a partial suffix.
fn trial_reply(bytes: &[u8], stopped: bool) -> Value {
    let mut fallback = json!({"status": if stopped { "stopped" } else { "translation-failed" }});
    for line in bytes.split(|&byte| byte == b'\n') {
        let Ok(reply) = serde_json::from_slice::<Value>(line) else {
            break;
        };
        if reply["status"] != "admitted" && reply["status"] != "submitting" {
            if reply["status"] != "unknown" {
                return reply;
            }
            break;
        }
        fallback["unconfirmed"] = (reply["status"] == "submitting").into();
        fallback["kind"] = reply["kind"].clone();
        fallback["taskId"] = reply["taskId"].clone();
    }
    fallback
}

// Send credentials only through the child's private stdin. This client
// can attach to an existing resident, but has no owner-starting operation.
fn exchange(slot: &active::Active, request: &Value, stop: &Stop) -> Result<Value> {
    let mut client = node(slot)?
        .arg("src/tray-setup.mjs")
        .arg(&slot.data)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let sent = client
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(request)?);
    let output = client.stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        output
            .take(8 * 1024 * 1024)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let trial = request["action"] == "sample" || request["action"] == "result";
    let limit = if trial { 180 } else { 30 };
    let until = Instant::now() + Duration::from_secs(limit);
    let status = loop {
        if let Some(status) = client.try_wait()? {
            break status;
        }
        if stop.load(Ordering::Acquire) || Instant::now() >= until {
            // This child only owns the reply pipe. An admitted host task survives.
            let _ = client.kill();
            let _ = client.wait();
            let bytes = reader.join().map_err(|_| "Settings reader stopped")??;
            return Ok(if trial {
                trial_reply(&bytes, true)
            } else {
                json!({"status":"unknown"})
            });
        }
        thread::sleep(Duration::from_millis(35));
    };
    let bytes = reader.join().map_err(|_| "Settings reader stopped")??;
    sent?;
    if trial {
        return Ok(trial_reply(&bytes, false));
    }
    if !status.success() {
        return Err("Settings unavailable".into());
    }
    Ok(serde_json::from_slice(&bytes)?)
}

fn options(kit: &Path) -> Value {
    startup_options(kit, None)
        .ok()
        .map(|pair| json!(pair))
        .unwrap_or(Value::Null)
}

fn load(kit: &Path, start: bool) -> Result<Value> {
    let slot = installed(kit)?;
    let mut state = status(&slot).unwrap_or_else(|_| "unknown".into());
    if start && state == "absent" {
        let result = node(&slot)?
            .args(["tray/bridge.mjs", "start"])
            .arg(&slot.data)
            .output()?;
        state = status(&slot).unwrap_or_else(|_| "unknown".into());
        if !result.status.success() && state != "ready" {
            state = "unknown".into();
        }
    }
    let mut reply = if state == "ready" {
        exchange(&slot, &json!({"action":"load"}), &Stop::default())
            .unwrap_or(json!({"status":"unknown"}))
    } else {
        json!({"status":state})
    };
    reply["mcp"] = slot.receipt["active"]["mcp"].clone();
    reply["options"] = options(kit);
    reply["revision"] = slot.receipt["revision"].clone();
    Ok(reply)
}

fn perform(kit: &Path, input: Value, stop: Stop) -> Result<Value> {
    let action = input["action"].as_str().ok_or("Missing action")?;
    if action == "load" || action == "start" {
        return load(kit, action == "start");
    }
    let slot = installed(kit)?;
    if slot.receipt["revision"] != input["revision"] {
        return Err("Installation changed".into());
    }
    let before = &input["options"];
    let desired = &input["desired"];
    let apply = action == "save" && before.is_array() && before != desired;
    if apply {
        let current = options(kit);
        if current != *before {
            return Ok(json!({"status":"options-changed","options":current}));
        }
    }
    let mut result = if input["version"].is_array() {
        exchange(&slot, &input, &stop)?
    } else if action == "save" {
        json!({"status":"saved"})
    } else {
        json!({"status":"skipped"})
    };
    if action == "save" && result["status"] == "saved" {
        if apply && options(kit) == *before {
            let next = (
                desired[0].as_bool().ok_or("Host option")?,
                desired[1].as_bool().ok_or("Login option")?,
            );
            let _ = startup_options(kit, Some(next));
        }
        result["options"] = options(kit);
        if apply && result["options"] != *desired {
            result["status"] = "options-failed".into();
        }
    }
    Ok(result)
}

fn label(ui: &Ui, en: &str, zh: &str) -> SharedString {
    if ui.get_en() { en.into() } else { zh.into() }
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}

fn system_en() -> bool {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetUserDefaultUILanguage() -> u16;
        }
        // SAFETY: this system query takes no pointers and retains no state.
        unsafe { GetUserDefaultUILanguage() & 0x03ff != 4 }
    }
    #[cfg(not(windows))]
    {
        true
    }
}

fn en_for(locale: i32) -> bool {
    match locale {
        1 => false,
        2 => true,
        _ => system_en(),
    }
}

fn index(items: &Value, test: impl Fn(&Value) -> bool) -> i32 {
    items
        .as_array()
        .and_then(|rows| rows.iter().position(test))
        .map(|i| i as i32)
        .unwrap_or(-1)
}

fn service(view: &Value, selected: i32) -> &Value {
    &view["services"][(selected - 1) as usize]
}

fn pick(ui: &Ui, view: &Value) {
    let row = service(view, ui.get_service());
    ui.set_provider(row["kind"] == "provider");
    ui.set_repair_label(if row["kind"] == "repair" {
        text(&row["label"]).into()
    } else {
        "".into()
    });
    ui.set_local(row["local"] == true);
    ui.set_model_id(text(&row["model"]).into());
    ui.set_secret("".into());
}

fn choices(ui: &Ui, view: &Value) {
    let codes: Vec<SharedString> = view["languageChoices"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|row| {
            if ui.get_en() {
                row[2].as_str().unwrap_or(text(&row[0])).into()
            } else {
                text(&row[1]).into()
            }
        })
        .collect();
    ui.set_languages(slint::ModelRc::new(slint::VecModel::from(codes)));
    let current = if view["missing"] == true {
        label(
            ui,
            "Current service unavailable",
            "原服务不可用，请重新选择",
        )
    } else if text(&view["selection"]).is_empty() {
        label(ui, "Choose later", "暂不选择")
    } else {
        text(&view["selection"]).into()
    };
    let mut names = vec![current.clone()];
    ui.set_suggested(0);
    for row in view["services"].as_array().into_iter().flatten() {
        let prefix = if row["kind"] == "saved" {
            label(ui, "Use ", "使用 ")
        } else if row["kind"] == "repair" {
            label(ui, "Finish ", "继续设置 ")
        } else if row["kind"] == "public" {
            label(ui, "Set as default · ", "设为默认 · ")
        } else {
            label(ui, "Add ", "添加 ")
        };
        if row["kind"] == "public" && text(&view["selection"]).is_empty() && ui.get_suggested() == 0
        {
            ui.set_suggested(names.len() as i32);
            ui.set_suggestion(format!("{}{}", prefix, text(&row["label"])).into());
        }
        let name = if row["kind"] == "repair" {
            text(&row["shortLabel"])
        } else {
            text(&row["label"])
        };
        names.push(format!("{prefix}{name}").into());
    }
    ui.set_services(slint::ModelRc::new(slint::VecModel::from(names)));
    ui.set_selected(
        format!(
            "{} → {}\n{}",
            text(&view["languages"]["source"]),
            text(&view["languages"]["target"]),
            current
        )
        .into(),
    );
}

fn set_status(ui: &Ui, status: &str) {
    ui.set_can_start(status == "absent");
    ui.set_status(match status {
        "ready" => label(ui, "Host running", "后台运行中"),
        "absent" => label(ui, "Host stopped", "后台未启动"),
        "starting" => label(ui, "Starting host…", "后台正在启动…"),
        _ => label(ui, "Host status unknown", "暂时无法确认后台状态"),
    });
}

fn render(ui: &Ui, state: &mut Value, result: Value) {
    if let Some(mcp) = result["mcp"].as_bool() {
        ui.set_mcp(mcp);
    }
    let status = text(&result["status"]);
    let previous = &state["view"];
    if result.get("options").is_some() {
        let opts = &result["options"];
        ui.set_options_ready(opts.is_array());
        ui.set_start_host(opts[0] == true);
        ui.set_start_login(opts[1] == true);
    }
    match status {
        "skipped" => {
            let _ = ui.hide();
            return;
        }
        "translated" => {
            ui.set_recovery("".into());
            ui.set_task_id("".into());
            ui.set_translation(text(&result["translation"]).into());
            ui.set_message(label(
                ui,
                "Select the translation to copy it.",
                "选中译文即可复制。",
            ));
            return;
        }
        "unchanged" => {
            ui.set_recovery("".into());
            ui.set_task_id("".into());
            ui.set_unchanged(true);
            ui.set_message(label(
                ui,
                "The result kept the original text.",
                "本次结果保留了原文。",
            ));
            return;
        }
        "translation-failed" | "stopped" => {
            let id = text(&result["taskId"]);
            let valid = id.len() <= 256
                && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
            if valid && result["kind"] == "translate" {
                ui.set_task_id(id.into());
                ui.set_recovery(format!(r".\ivoraige-cli.exe text --task {id}").into());
            } else if ui.get_task_id().is_empty() {
                ui.set_recovery(if valid {
                    format!(r".\ivoraige-cli.exe task {id}").into()
                } else {
                    r".\ivoraige-cli.exe tasks".into()
                });
            }
            ui.set_message(if result["unconfirmed"] == true {
                label(
                    ui,
                    "Request unconfirmed. Check the task before trying again.",
                    "尚未确认请求是否送达，请先查看原任务。",
                )
            } else if status == "stopped" {
                label(
                    ui,
                    "Stopped waiting. The task may still finish.",
                    "已停止等待，后台任务可能仍在继续。",
                )
            } else if !ui.get_task_id().is_empty() {
                label(
                    ui,
                    "Check the original task without resending the sample.",
                    "请查看原任务，读取结果不会重新发送示例。",
                )
            } else {
                label(
                    ui,
                    "Check tasks and service settings before trying again.",
                    "请先核对任务和服务设置，再决定是否重新试译。",
                )
            });
            return;
        }
        "options-changed" => {
            state["options"] = result["options"].clone();
            ui.set_message(label(
                ui,
                "Startup options changed. Check them before saving.",
                "启动选项已变化，请核对后重新保存。",
            ));
            return;
        }
        _ => {}
    }
    let view = &result["view"];
    let preserve =
        previous.is_object() && (status == "changed" || status == "failed" || status == "invalid");
    ui.set_ready(view.is_object());
    ui.set_saved(status == "saved");
    ui.set_preview(false);
    ui.set_translation("".into());
    ui.set_unchanged(false);
    ui.set_task_id("".into());
    ui.set_recovery("".into());
    ui.set_sample(text(&view["sample"]).into());
    if view.is_object() {
        let old_service = service(previous, ui.get_service()).clone();
        let selected = ui.get_service();
        let pair = (ui.get_source(), ui.get_target());
        let locale = if preserve {
            ui.get_locale()
        } else {
            match text(&view["locale"]) {
                "zh" => 1,
                "en" => 2,
                _ => 0,
            }
        };
        ui.set_locale(locale);
        ui.set_en(en_for(locale));
        choices(ui, view);
        let direction = if preserve {
            pair
        } else {
            let at = |key: &str| {
                index(&view["languageChoices"], |row| {
                    row[0] == view["languages"][key]
                })
            };
            (at("source"), at("target"))
        };
        ui.set_source(direction.0);
        ui.set_target(direction.1);
        let keep = preserve
            && selected > 0
            && status == "changed"
            && old_service == *service(view, selected)
            && view["version"][0] == previous["version"][0]
            && view["version"][1] == previous["version"][1];
        ui.set_service(if keep { selected } else { 0 });
        if !keep {
            pick(ui, view);
        }
        set_status(ui, "ready");
    } else {
        ui.set_secret("".into());
        ui.set_selected(label(ui, "Startup options saved.", "已保存启动选项。"));
        if status != "saved" {
            set_status(ui, status);
        }
    }
    if result.get("revision").is_some() {
        state["revision"] = result["revision"].clone();
    }
    if result.get("options").is_some() {
        state["options"] = result["options"].clone();
    }
    state["view"] = view.clone();
    let writes = result["writes"].as_array();
    let wrote = |key: &str| writes.is_some_and(|items| items.iter().any(|s| s == key));
    ui.set_message(match status {
        "saved" if !ui.get_sample().is_empty() => label(
            ui,
            "Try a sentence or close this window.",
            "可以试译一句，或直接关闭窗口。",
        ),
        "saved" => label(
            ui,
            "Return any time from the tray menu.",
            "随时可从托盘菜单重新打开。",
        ),
        "changed" => label(
            ui,
            "Settings changed. Review the service and direction again.",
            "设置已变更，请重新核对服务与方向。",
        ),
        "options-failed" if view.is_object() => label(
            ui,
            "Service settings saved. Check startup options.",
            "语言和服务已保存，请重新核对启动选项。",
        ),
        "options-failed" => label(
            ui,
            "Could not verify startup options.",
            "无法确认启动选项是否已保存。",
        ),
        "failed" if wrote("credential") => label(
            ui,
            "Key saved. Choose the saved service.",
            "密钥已保存，请选择已保存的服务。",
        ),
        "failed" if result["repairName"].is_string() => {
            let name = text(&result["repairName"]);
            label(
                ui,
                &format!("Choose “Finish {name}” in the service list."),
                &format!("在服务列表选择“继续设置 {name}”。"),
            )
        }
        "failed" if wrote("connection") => label(
            ui,
            "Connection saved. Reopen settings and choose the saved service.",
            "连接已保存，请重开设置并选择已保存的服务。",
        ),
        "invalid" | "failed" => label(
            ui,
            "Check the model ID and settings, then retry.",
            "请核对模型 ID 和设置，再试一次。",
        ),
        "ready" | "absent" if !ui.get_options_ready() => label(
            ui,
            "Change startup options in the tray menu.",
            "启动选项暂不可用，可从托盘菜单查看。",
        ),
        "ready" | "absent" | "starting" => label(
            ui,
            "Right-click the tray icon to return.",
            "以后右键单击托盘图标即可重新进入。",
        ),
        _ => label(
            ui,
            "Refresh to reconnect or use the tray menu.",
            "请刷新以重新连接，或从托盘菜单检查后台。",
        ),
    });
}

fn request(ui: &Ui, state: &Value, action: &str) -> Value {
    let view = &state["view"];
    let row = service(view, ui.get_service());
    let codes = &view["languageChoices"];
    let locale = match ui.get_locale() {
        1 => json!("zh"),
        2 => json!("en"),
        _ => Value::Null,
    };
    let mut input = json!({"action":action,"version":view["version"],"revision":state["revision"]});
    if action == "save" {
        input["options"] = state["options"].clone();
        input["desired"] = json!([ui.get_start_host(), ui.get_start_login()]);
        input["locale"] = locale;
        input["languages"] = json!({"source":codes[ui.get_source() as usize][0],"target":codes[ui.get_target() as usize][0]});
        if row.is_object() {
            input["service"] = json!({"key":row["key"]});
            if row["kind"] == "provider" {
                input["service"]["model"] = ui.get_model_id().trim().into();
            }
            if row["kind"] == "provider" || row["kind"] == "repair" {
                input["service"]["secret"] = ui.get_secret().trim().into();
            }
        }
    }
    if action == "result" {
        input["taskId"] = ui.get_task_id().to_string().into();
    }
    if action == "sample" || action == "result" {
        input["reportTask"] = true.into();
    }
    if action == "save" || action == "sample" {
        input["confirmed"] = true.into();
    }
    input
}

fn bind(ui: &Ui, kit: PathBuf, state: Rc<RefCell<Value>>) {
    let config_kit = kit.clone();
    ui.on_client_config(move || {
        super::client_config::configuration(&config_kit).unwrap_or_default()
    });
    let weak = ui.as_weak();
    let fields = state.clone();
    ui.on_update_service(move || {
        if let Some(ui) = weak.upgrade() {
            pick(&ui, &fields.borrow()["view"]);
            ui.set_message(if ui.get_repair_label().is_empty() {
                "".into()
            } else {
                label(
                    &ui,
                    "Check the model and address before saving.",
                    "请在保存前核对模型与地址。",
                )
            });
        }
    });
    let weak = ui.as_weak();
    let fields = state.clone();
    ui.on_switch_locale(move || {
        if let Some(ui) = weak.upgrade() {
            let (source, target, service) = (ui.get_source(), ui.get_target(), ui.get_service());
            ui.set_en(en_for(ui.get_locale()));
            choices(&ui, &fields.borrow()["view"]);
            ui.set_source(source);
            ui.set_target(target);
            ui.set_service(service);
            set_status(&ui, "ready");
            ui.set_message("".into());
        }
    });
    let weak = ui.as_weak();
    let direction = Rc::new(RefCell::new((ui.get_source(), ui.get_target())));
    let pair = direction.clone();
    ui.on_update_language(move |field| {
        if let Some(ui) = weak.upgrade() {
            let mut old = pair.borrow_mut();
            if ui.get_source() == ui.get_target() {
                if field == 0 {
                    ui.set_target(old.0);
                } else {
                    ui.set_source(old.1);
                }
            }
            *old = (ui.get_source(), ui.get_target());
        }
    });
    let weak = ui.as_weak();
    let fields = state.clone();
    ui.on_finish(move |action, output| {
        let Some(ui) = weak.upgrade() else {
            return;
        };
        ui.set_waiting(false);
        ui.set_busy(false);
        if ui.get_close_after_stop() {
            let _ = ui.hide();
            return;
        }
        let mut result = serde_json::from_str(&output).unwrap_or(json!({"status":"unknown"}));
        if (action == "sample" || action == "result") && result["status"] == "unknown" {
            result["status"] = "translation-failed".into();
        }
        render(&ui, &mut fields.borrow_mut(), result);
        *direction.borrow_mut() = (ui.get_source(), ui.get_target());
    });
    let weak = ui.as_weak();
    let stop = Stop::default();
    ui.on_request(move |action| {
        let Some(ui) = weak.upgrade() else {
            return;
        };
        if action == "stop" && ui.get_waiting() {
            stop.store(true, Ordering::Release);
            return;
        }
        if ui.get_busy() {
            return;
        }
        if action == "close" || (action == "skip" && !ui.get_ready()) {
            let _ = ui.hide();
            return;
        }
        stop.store(false, Ordering::Release);
        let input = request(&ui, &state.borrow(), &action);
        ui.set_busy(true);
        ui.set_waiting(action == "sample" || action == "result");
        ui.set_message(if action == "result" {
            label(&ui, "Reading the original task…", "正在读取原任务…")
        } else if ui.get_waiting() {
            label(&ui, "Translating…", "正在试译…")
        } else if action == "save" {
            label(&ui, "Saving…", "正在保存…")
        } else {
            label(&ui, "Checking settings…", "正在读取设置…")
        });
        if action == "start" {
            set_status(&ui, "starting");
        }
        let weak = ui.as_weak();
        let kit = kit.clone();
        let signal = stop.clone();
        let action = action.to_string();
        thread::spawn(move || {
            let reply = perform(&kit, input, signal.clone()).unwrap_or(json!({"status":"unknown"}));
            let _ = weak.upgrade_in_event_loop(move |ui| {
                ui.invoke_finish(action.into(), reply.to_string().into());
            });
        });
    });
    let weak = ui.as_weak();
    ui.window().on_close_requested(move || {
        if let Some(ui) = weak.upgrade() {
            if ui.get_waiting() {
                ui.set_close_after_stop(true);
                ui.invoke_request("stop".into());
            }
            if ui.get_busy() {
                return slint::CloseRequestResponse::KeepWindowShown;
            }
        }
        slint::CloseRequestResponse::HideWindow
    });
}

pub fn run(kit: PathBuf, first: bool) -> Result<()> {
    let initial = load(&kit, false)?;
    let already_handled = matches!(text(&initial["view"]["progress"]), "skipped" | "complete");
    let acknowledge = || {
        if let Ok(mut tray) = tray_command(&kit) {
            let _ = tray.arg("basic-shown").status();
        }
    };
    if first && already_handled {
        acknowledge();
        return Ok(());
    }
    let ui = Ui::new()?;
    ui.set_en(system_en());
    let state = Rc::new(RefCell::new(json!({})));
    render(&ui, &mut state.borrow_mut(), initial);
    bind(&ui, kit.clone(), state);
    ui.show()?;
    acknowledge();
    slint::run_event_loop()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use slint::Model;

    fn ui() -> Result<Ui> {
        slint::platform::set_platform(Box::new(super::super::tests::Headless))?;
        Ok(Ui::new()?)
    }

    fn capture(ui: &Ui, name: &str) -> Result<()> {
        let Some(root) = std::env::var_os("IVORAIGE_BASIC_SNAPSHOTS") else {
            return Ok(());
        };
        ui.window().set_size(slint::PhysicalSize::new(540, 570));
        ui.show()?;
        let image = ui.window().take_snapshot()?;
        assert_eq!((image.width(), image.height()), (540, 570));
        std::fs::write(
            PathBuf::from(root).join(format!("{name}.rgba")),
            image.as_bytes(),
        )?;
        Ok(())
    }

    #[test]
    fn offline_settings_do_not_offer_start_for_unknown_state() -> Result<()> {
        let ui = ui()?;
        let mut state = json!({});
        for status in ["absent", "starting", "unknown", "temporary", "draining"] {
            render(
                &ui,
                &mut state,
                json!({"status":status,"options":[true,false],"revision":"one"}),
            );
            assert!(!ui.get_ready() && ui.get_options_ready());
            assert_eq!(ui.get_can_start(), status == "absent");
            assert!(ui.get_start_host() && !ui.get_start_login());
            ui.set_start_host(false);
            let input = request(&ui, &state, "save");
            assert_eq!(input["desired"], json!([false, false]));
            assert!(!input["version"].is_array());
        }
        Ok(())
    }

    #[test]
    fn basic_controls_use_snapshots_and_only_save_transmits_a_key() -> Result<()> {
        let ui = ui()?;
        let state = Rc::new(RefCell::new(json!({})));
        let version = json!(["owner", 1, 2, "zh", "en", "zh-CN"]);
        let mut view = json!({"version":version,"locale":"zh",
            "languages":{"source":"en","target":"zh-CN"},"languageChoices":[["en","英语","English"],["zh-CN","简体中文","Chinese (China)"]],
            "services":[{"key":"public/a","kind":"public","label":"bilibili · Index-Translate-35B-A3B"},
              {"key":"provider/b","kind":"provider","label":"DeepSeek","model":"deepseek-flash","local":false}]});
        render(
            &ui,
            &mut state.borrow_mut(),
            json!({"status":"ready","options":[true,false],"revision":"one","view":view}),
        );
        bind(&ui, PathBuf::new(), state.clone());
        assert_eq!(ui.get_services().row_count(), 3);
        assert_eq!(ui.get_suggested(), 1);
        assert!(ui.get_suggestion().contains("Index-Translate"));
        assert_eq!(ui.get_languages().row_data(1).unwrap(), "简体中文");
        capture(&ui, "basic-zh")?;
        ui.set_source(1);
        ui.invoke_update_language(0);
        assert_eq!(ui.get_target(), 0);
        ui.set_service(2);
        ui.invoke_update_service();
        assert!(ui.get_provider() && !ui.get_local());
        ui.set_secret("test-only".into());
        ui.set_locale(2);
        ui.invoke_switch_locale();
        assert!(ui.get_en());
        ui.set_mcp(true);
        capture(&ui, "basic-en")?;
        assert_eq!(ui.get_source(), 1);
        let save = request(&ui, &state.borrow(), "save");
        assert_eq!(save["languages"], json!({"source":"zh-CN","target":"en"}));
        assert_eq!(save["service"]["secret"], "test-only");
        assert_eq!(save["version"], version);
        assert!(
            !request(&ui, &state.borrow(), "skip")
                .to_string()
                .contains("test-only")
        );
        view["services"]
            .as_array_mut()
            .unwrap()
            .push(json!({"kind":"repair","key":"recover",
            "shortLabel":"ollama · 31cde042","local":true,
            "label":"ollama · llama3.2 · http://127.0.0.1:11434/v1 · 31cde042"}));
        ui.invoke_finish(
            "save".into(),
            json!({"status":"failed","writes":["connection"],"repairName":"ollama · 31cde042","view":view,"options":[true,false]})
                .to_string()
                .into(),
        );
        assert!(ui.get_message().contains("Finish ollama · 31cde042"));
        assert!(ui.get_secret().is_empty());
        assert_eq!(
            ui.get_services().row_data(3).unwrap(),
            "Finish ollama · 31cde042"
        );
        ui.set_service(3);
        ui.invoke_update_service();
        assert!(!ui.get_provider() && ui.get_local());
        assert!(ui.get_repair_label().contains("127.0.0.1:11434"));
        capture(&ui, "basic-repair")?;
        ui.set_secret("replacement".into());
        let repair = request(&ui, &state.borrow(), "save");
        assert_eq!(repair["confirmed"], true);
        assert_eq!(
            repair["service"],
            json!({"key":"recover","secret":"replacement"})
        );
        assert!(request(&ui, &state.borrow(), "skip")["service"].is_null());
        view["selection"] = "B".into();
        view["sample"] = "The train".into();
        ui.invoke_finish(
            "save".into(),
            json!({"status":"saved","view":view,"options":[true,false]})
                .to_string()
                .into(),
        );
        assert!(ui.get_saved() && !ui.get_preview());
        assert_eq!(ui.get_suggested(), 0);
        assert!(ui.get_secret().is_empty());
        assert_eq!(ui.get_sample(), "The train");
        ui.set_preview(true);
        ui.set_busy(true);
        ui.set_waiting(true);
        ui.invoke_request("stop".into());
        ui.invoke_finish(
            "sample".into(),
            json!({"status":"stopped"}).to_string().into(),
        );
        assert!(!ui.get_waiting() && !ui.get_close_after_stop() && ui.get_saved());
        assert!(ui.get_task_id().is_empty() && ui.get_recovery().ends_with("tasks"));
        let pending = trial_reply(
            br#"{"status":"submitting","kind":"translate","taskId":"local.text-123"}"#,
            true,
        );
        assert_eq!(pending["taskId"], "local.text-123");
        assert_eq!(pending["unconfirmed"], true);
        let reply = trial_reply(b"{\"status\":\"admitted\",\"kind\":\"import\",\"taskId\":\"in\"}\n{\"status\":\"admitted\",\"kind\":\"translate\",\"taskId\":\"saved.123\"}\n{\"status\":", true);
        ui.invoke_finish("sample".into(), reply.to_string().into());
        assert_eq!(ui.get_task_id(), "saved.123");
        assert!(ui.get_recovery().ends_with("text --task saved.123"));
        let read = request(&ui, &state.borrow(), "result");
        assert_eq!(read["taskId"], "saved.123");
        assert!(!read["confirmed"].is_boolean() && read["service"].is_null());
        ui.invoke_finish(
            "result".into(),
            json!({"status":"unknown"}).to_string().into(),
        );
        assert_eq!(ui.get_task_id(), "saved.123");
        capture(&ui, "basic-recovery")?;
        ui.invoke_finish(
            "sample".into(),
            json!({"status":"translated","translation":"列车"})
                .to_string()
                .into(),
        );
        assert_eq!(ui.get_translation(), "列车");
        assert!(ui.get_task_id().is_empty() && ui.get_recovery().is_empty());
        capture(&ui, "basic-result")?;
        ui.invoke_finish(
            "sample".into(),
            json!({"status":"translation-failed"}).to_string().into(),
        );
        assert!(ui.get_saved());
        Ok(())
    }
}
