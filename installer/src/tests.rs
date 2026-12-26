// SPDX-License-Identifier: MIT
use super::{
    Entry, Installation, Scope,
    launch::{command, data_dir, root},
    registration::{Registration, discover_with},
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::Path};

const ID: &str = "ac1d05ef-732e-4071-a434-9aada462b031";
const REVISION: &str = "087839cc-841b-4a15-b452-094201f45255";
const VERSION: &str = "0.1.0-a0123456789f";

fn record() -> Value {
    json!({
        "product": "ivoraige", "format": 2, "scope": "user",
        "installId": ID, "revision": REVISION,
        "active": {
            "id": VERSION, "version": "0.1.0",
            "entries": { "web": false, "desktop": true, "tray": false }
        }
    })
}

fn write(dir: &Path, record: &Value) {
    fs::create_dir_all(dir.join("maintenance")).unwrap();
    fs::write(
        dir.join("maintenance/installation.json"),
        record.to_string(),
    )
    .unwrap();
}

#[test]
fn format_accepts_only_numeric_two_and_emits_an_integer() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let path = dir.join("maintenance/installation.json");
    fs::create_dir(dir.join("maintenance")).unwrap();
    let mut template = record();
    template["format"] = json!("FORMAT");
    let template = template.to_string();
    // Keep exponent notation intact until the production reader parses the file.
    for literal in ["2", "2.0", "2e0", "20e-1"] {
        fs::write(&path, template.replace(r#""FORMAT""#, literal)).unwrap();
        let install = Installation::read(dir.into()).unwrap();
        let emitted = serde_json::to_value(install.state).unwrap();
        assert_eq!(emitted["format"].as_u64(), Some(2), "{literal}");
    }
}

#[test]
fn installed_entry_rejects_invalid_records_without_preview_fallback() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    fs::write(dir.join("installation.json"), r#"{"format":1}"#).unwrap();
    assert!(Installation::read(dir.into()).is_err());
    for (field, bad) in [
        ("/product", json!("another-app")),
        ("/format", json!(1)),
        ("/format", json!(2.5)),
        ("/format", json!("2")),
        ("/format", json!(true)),
        ("/format", json!(false)),
        ("/format", Value::Null),
        ("/scope", json!("global")),
        ("/scope", json!({"user": null})),
        ("/installId", json!(ID.to_uppercase())),
        ("/revision", json!(REVISION.replace('-', ""))),
        ("/active/id", json!("0.1.1-a0123456789f")),
        ("/active/id", json!("0.1.0-A0123456789F")),
        ("/active/id", json!("0.1.0-a0123456789")),
        ("/active/id", json!("0.1.0-../a01234567")),
        ("/active/entries", json!([true, false, true])),
        ("/active/entries/tray", json!(0)),
        ("/active/entries/desktop", Value::Null),
    ] {
        let mut state = record();
        *state.pointer_mut(field).unwrap() = bad;
        write(dir, &state);
        assert!(Installation::read(dir.into()).is_err(), "{field}");
    }
    let mut state = record();
    state["active"]["entries"]["mcp"] = json!(true);
    write(dir, &state);
    assert!(Installation::read(dir.into()).is_err());
    for version in [
        "0.123456789.1",
        "0.01.0",
        "0.1",
        "0.1.0.0",
        "0..1",
        "../1.2.3",
        "0.1.-1",
    ] {
        let mut state = record();
        state["active"]["version"] = json!(version);
        state["active"]["id"] = json!(format!("{version}-a0123456789f"));
        write(dir, &state);
        assert!(Installation::read(dir.into()).is_err(), "{version}");
    }
}

#[test]
fn launcher_locations_distinguish_an_install_root_named_bin() {
    let dir = Path::new("自定义 安装/bin");
    assert_eq!(root(&dir.join("ivoraige.exe"), Entry::Gui).unwrap(), dir);
    assert_eq!(
        root(&dir.join("ivoraige-cli.exe"), Entry::Console).unwrap(),
        dir
    );
    assert_eq!(
        root(&dir.join("BIN/IvOraige.exe"), Entry::Console).unwrap(),
        dir
    );
}

#[cfg(windows)]
#[test]
fn windows_extended_paths_use_the_same_root_as_node() {
    for (file, expected) in [
        (r"\\?\C:\中文 路径\ivoraige-cli.exe", r"C:\中文 路径"),
        (
            r"\\?\UNC\host\share\app\bin\ivoraige.exe",
            r"\\host\share\app",
        ),
    ] {
        assert_eq!(
            root(Path::new(file), Entry::Console).unwrap(),
            Path::new(expected)
        );
    }
}

#[test]
fn each_entry_uses_its_own_record_and_the_callers_data_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("安装 根");
    let data = tmp.path().join("用户 数据");
    let mut state = record();
    state["scope"] = json!("machine");
    let expected = state.clone();
    state["dataDir"] = json!("ignored");
    state["active"]["command"] = json!("ignored");
    write(&dir, &state);

    assert_eq!(
        data_dir(None, Some(tmp.path().into())).unwrap(),
        tmp.path().join("ivoraige")
    );
    assert_eq!(data_dir(Some(data.clone().into()), None).unwrap(), data);
    assert!(data_dir(Some("relative".into()), Some(tmp.path().into())).is_err());
    assert!(data_dir(None, None).is_err());

    for (entry, script) in [
        (Entry::Gui, "windows-launch.mjs"),
        (Entry::Console, "cli.mjs"),
    ] {
        let install = Installation::read(dir.clone()).unwrap();
        let cmd = command(&install, &data, entry).unwrap();
        let version = dir.join("versions").join(VERSION);
        let app = version.join("app");
        assert_eq!(cmd.get_program(), version.join("runtime/node.exe"));
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            [app.join("src").join(script)]
        );
        assert_eq!(cmd.get_current_dir(), None);
        let vars: BTreeMap<_, _> = cmd
            .get_envs()
            .map(|(key, value)| (key.to_str().unwrap(), value))
            .collect();
        assert_eq!(vars["IVORAIGE_INSTALL_ROOT"], Some(dir.as_os_str()));
        assert_eq!(vars["IVORAIGE_APP_ROOT"], Some(app.as_os_str()));
        assert_eq!(vars["IVORAIGE_DATA_DIR"], Some(data.as_os_str()));
        assert_eq!(vars["IVORAIGE_INSTALL_REVISION"], Some(REVISION.as_ref()));
        let state = vars["IVORAIGE_INSTALL_STATE"].unwrap().to_str().unwrap();
        assert_eq!(serde_json::from_str::<Value>(state).unwrap(), expected);
        for name in [
            "IVORAIGE_STARTUP_VIEW",
            "IVORAIGE_START_MINIMIZED",
            "IVORAIGE_TRAY_ACK",
            "IVORAIGE_TRAY_KEY",
            "NODE_OPTIONS",
            "NODE_PATH",
            "NODE_COMPILE_CACHE",
            "IVORAIGE_STORE",
            "IVORAIGE_CHANNEL_ROOT",
            "IVORAIGE_CHANNEL_VARIANT",
        ] {
            assert_eq!(vars[name], None);
        }
    }
}

#[test]
fn discovery_distinguishes_missing_keys_broken_records_and_two_valid_scopes() {
    use Scope::{Machine, User};
    let tmp = tempfile::tempdir().unwrap();
    let user = tmp.path().join("用户 空格");
    let machine = tmp.path().join("全机 空格");
    let lookup = |scope| {
        Ok(Some(Registration {
            location: if scope == User {
                user.clone()
            } else {
                machine.clone()
            },
            id: if scope == User { ID } else { REVISION }.into(),
        }))
    };
    assert!(discover_with(User, |_| Ok(None)).unwrap().is_none());
    assert!(discover_with(User, |_| Err("unreadable")).is_err());
    assert!(discover_with(User, lookup).is_err());

    write(&user, &record());
    let mut state = record();
    state["installId"] = json!(REVISION);
    write(&machine, &state);
    assert!(discover_with(Machine, lookup).is_err()); // user scope in HKLM
    state["scope"] = json!("machine");
    write(&machine, &state);
    assert_eq!(discover_with(User, lookup).unwrap().unwrap().root, user);
    assert_eq!(
        discover_with(Machine, lookup).unwrap().unwrap().root,
        machine
    );
    state["active"]["version"] = json!("10000000.1.0");
    state["active"]["id"] = json!("10000000.1.0-a0123456789f");
    write(&machine, &state);
    assert_eq!(
        discover_with(Machine, lookup)
            .unwrap()
            .unwrap()
            .state
            .active
            .version,
        "10000000.1.0"
    );
    state["active"]["version"] = json!("100000000.1.0");
    state["active"]["id"] = json!("100000000.1.0-a0123456789f");
    write(&machine, &state);
    assert!(discover_with(Machine, lookup).is_err());
    let mut state = record();
    state["scope"] = json!("machine");
    state["installId"] = json!(ID);
    write(&machine, &state);
    assert!(discover_with(Machine, lookup).is_err()); // stale registration
}
