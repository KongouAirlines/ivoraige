// SPDX-License-Identifier: MIT
use super::*;
use std::os::windows::fs::OpenOptionsExt;
use tempfile::tempdir;

const ID: &str = "3867d9c1-9ccb-4053-8851-3fd42f03fd14";
const SLOT: &str = "0.1.0-012345abcdef";

#[test]
fn explicit_switches_retain_all_eight_selections() {
    for i in 0..8 {
        let value = format!("{i:03b}");
        let e = entries(OsStr::new(&value)).unwrap();
        assert_eq!(
            (e.web, e.desktop, e.tray),
            (i & 4 != 0, i & 2 != 0, i & 1 != 0)
        );
    }
    for invalid in ["", "11", "1110", "00x", "web", "２10"] {
        assert!(entries(OsStr::new(invalid)).is_err());
    }
    assert!(install_id(OsStr::new("../other")).is_err());
}

fn prepare(root: &Path, created: bool) -> std::path::PathBuf {
    let stage = files::staging(root, ID);
    let version = stage.join("versions").join(SLOT);
    fs::create_dir_all(version.join("app")).unwrap();
    fs::write(version.join("app/test.js"), "owned").unwrap();
    fs::create_dir(stage.join("bin")).unwrap();
    for relative in [GUI, CLI, "bin/ivoraige.exe"] {
        fs::write(stage.join(relative), "owned").unwrap();
    }
    let record = serde_json::json!({
        "product":"ivoraige","scope":"user","format":2,"installId":ID,
        "revision":Uuid::new_v4().to_string(), "active":{
            "id":SLOT,"version":"0.1.0","entries":{"desktop":false,"web":true,"tray":false}
        }
    });
    files::write_receipt(&stage, &record, vec!["app/test.js".into()], created).unwrap();
    stage
}

#[test]
fn user_target_accepts_an_empty_directory_and_leaves_unknown_files_and_data() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("程序 files");
    fs::create_dir(&root).unwrap();
    assert_eq!(files::empty_target(&root, Scope::User), Ok(false));
    let stage = prepare(&root, false);
    assert!(!root.join("maintenance/installation.json").exists());
    files::commit(&stage, &root).unwrap();
    fs::remove_dir(stage).unwrap();
    let extra = root.join("versions").join(SLOT).join("app/unowned");
    let data = tmp.path().join("project");
    fs::write(&extra, "personal").unwrap();
    fs::write(&data, "data").unwrap();
    assert!(files::empty_target(&root, Scope::User).is_err());
    assert!(files::rollback(&root, Scope::Machine, ID).is_err());
    let lock = OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(root.join(CLI))
        .unwrap();
    let install = Installation::read(root.clone()).unwrap();
    let inventory = files::Inventory::read(&install).unwrap();
    assert_eq!(inventory.check(), Err(Failure::Busy));
    drop(lock);
    inventory.check().unwrap();
    inventory.remove().unwrap();
    assert!(root.exists() && !root.join(CLI).exists());
    assert_eq!(fs::read_to_string(extra).unwrap(), "personal");
    assert_eq!(fs::read_to_string(data).unwrap(), "data");
}

#[test]
fn decline_or_publication_failure_does_not_register_or_replace_any_file() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("new");
    assert_eq!(files::empty_target(&root, Scope::User), Ok(true));
    let stage = prepare(&root, true);
    let foreign = root.join(CLI);
    fs::write(&foreign, "other").unwrap();
    assert!(files::commit(&stage, &root).is_err());
    assert_eq!(fs::read_to_string(&foreign).unwrap(), "other");
    fs::remove_file(foreign).unwrap();
    files::rollback(&root, Scope::User, ID).unwrap();
    assert!(!root.exists());
    for target in [
        r"Z:\",
        r"C:\A\..\B",
        r"C:\A. ",
        r"C:\A:another",
        r"\\host\share\folder",
        "relative",
    ] {
        assert!(security::location(Path::new(target), Scope::Machine).is_err());
    }
}

#[test]
fn changed_inventory_cannot_remove_files_outside_the_version() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let stage = prepare(root, false);
    files::commit(&stage, root).unwrap();
    let install = Installation::read(root.to_owned()).unwrap();
    let path = root.join("maintenance/owned.json");
    for entry in [
        "../data",
        "app/../../file",
        "runtime/C:/Windows",
        "other",
        "app/sub\\file",
        "app/.. /file",
    ] {
        let owned =
            serde_json::json!({"revision":install.state.revision,"files":[entry],"created":false});
        fs::write(&path, owned.to_string()).unwrap();
        assert!(files::Inventory::read(&install).is_err());
    }
    assert!(root.join(GUI).exists());
}
