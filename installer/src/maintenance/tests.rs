// SPDX-License-Identifier: MIT
use super::*;
use std::os::windows::fs::OpenOptionsExt;
use tempfile::tempdir;

const ID: &str = "3867d9c1-9ccb-4053-8851-3fd42f03fd14";
const SLOT: &str = "0.1.0-012345abcdef";

#[test]
fn only_same_version_changes_can_reuse_the_installed_catalog() {
    let online = OsStr::new("online");
    assert_eq!(
        payload("reuse", online, Some(VERSION)),
        Ok(Payload::Installed)
    );
    assert_eq!(payload("reuse", online, None), Err(Failure::Existing));
    assert_eq!(
        payload("reuse", online, Some("0.0.0")),
        Err(Failure::Existing)
    );
    assert_eq!(
        payload("reuse", OsStr::new("offline"), Some(VERSION)),
        Err(Failure::Existing)
    );
    assert_eq!(
        payload("install", online, Some(VERSION)),
        Ok(Payload::Online)
    );
    assert_eq!(
        payload("restore", online, Some(VERSION)),
        Ok(Payload::Previous)
    );
    assert_eq!(
        payload("resume", OsStr::new("offline"), Some(VERSION)),
        Ok(Payload::Offline)
    );
}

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
    files::write_receipt(&stage, &record, vec!["app/test.js".into()], created, None).unwrap();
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
fn interrupted_first_install_resumes_only_the_original_verified_program() {
    let temp = tempdir().unwrap();
    let src = temp.path();
    let root = src.join("custom 目录");
    components::tests::signed_cli(src).unwrap();
    for exe in [GUI, CLI] {
        fs::write(src.join(exe), "launcher").unwrap();
    }
    let selection = entries(OsStr::new("000")).unwrap();
    Request {
        source: src,
        root: &root,
        scope: Scope::User,
        payload: Payload::Online,
        selection: selection.clone(),
        runtime: false,
        prior: None,
    }
    .begin()
    .unwrap();
    let pending = Pending::read(src).unwrap();
    let publish = |recover| {
        first(
            src,
            &root,
            Scope::User,
            &pending.id,
            &pending.revision,
            &selection,
            recover,
        )
    };
    assert!(!root.join(GUI).exists());
    publish(false).unwrap();
    let extra = root.join("notes");
    fs::write(&extra, "mine").unwrap();
    fs::remove_file(src.join("current.json")).unwrap();

    // Simulate interruption after versions and bin. A conflicting GUI must
    // leave both copies and even the preceding pending CLI untouched.
    let stage = pending.stage(&root);
    fs::create_dir(&stage).unwrap();
    for member in [CLI, GUI, "maintenance"] {
        fs::rename(root.join(member), stage.join(member)).unwrap();
    }
    fs::write(root.join(GUI), "other").unwrap();
    assert_eq!(publish(true), Err(Failure::Existing));
    assert_eq!(fs::read_to_string(root.join(GUI)).unwrap(), "other");
    assert_eq!(fs::read_to_string(stage.join(GUI)).unwrap(), "launcher");
    assert!(stage.join(CLI).is_file() && !root.join(CLI).exists());
    fs::remove_file(root.join(GUI)).unwrap();
    fs::write(stage.join(GUI), "edit").unwrap();
    assert_eq!(publish(true), Err(Failure::Existing));
    assert!(stage.join(CLI).is_file() && !root.join(files::RECORD).exists());
    fs::write(stage.join(GUI), "launcher").unwrap();
    publish(true).unwrap();
    assert!(!stage.exists() && root.join(CLI).is_file() && root.join(GUI).is_file());
    publish(true).unwrap();
    assert_eq!(
        first(
            src,
            &root,
            Scope::User,
            ID,
            &pending.revision,
            &selection,
            true
        ),
        Err(Failure::Existing)
    );
    let node = root
        .join("versions")
        .join(Installation::read(root.clone()).unwrap().state.active.id)
        .join("runtime/node.exe");
    fs::write(&node, "edit").unwrap();
    assert_eq!(publish(true), Err(Failure::Existing));
    fs::write(node, "test").unwrap();
    fs::write(root.join(GUI), "foreign").unwrap();
    assert_eq!(publish(true), Err(Failure::Existing));
    assert_eq!(fs::read_to_string(extra).unwrap(), "mine");
    assert_eq!(fs::read_to_string(root.join(GUI)).unwrap(), "foreign");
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

fn replacement(root: &Path) -> std::path::PathBuf {
    let stage = prepare(root, false);
    let receipt = stage.join("maintenance/installation.json");
    let mut record: serde_json::Value =
        serde_json::from_slice(&fs::read(&receipt).unwrap()).unwrap();
    let revision = record["revision"].as_str().unwrap().to_owned();
    let slot = format!("0.1.0-{}", revision[..8].to_owned() + &revision[9..13]);
    fs::rename(
        stage.join("versions").join(SLOT),
        stage.join("versions").join(&slot),
    )
    .unwrap();
    record["active"]["id"] = slot.into();
    record["active"]["entries"]["web"] = false.into();
    fs::write(receipt, record.to_string()).unwrap();
    fs::write(stage.join(CLI), "replacement").unwrap();
    let target = files::staging(root, &revision);
    fs::rename(stage, &target).unwrap();
    target
}

#[test]
fn recover_before_or_after_windows_registration_without_losing_the_last_program() {
    for committed in [false, true] {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let stage = prepare(root, false);
        files::commit(&stage, root).unwrap();
        fs::remove_dir(&stage).unwrap();
        let extra = root.join("versions").join(SLOT).join("app/project");
        fs::write(&extra, "mine").unwrap();
        let prior = Installation::read(root.to_owned()).unwrap();
        let stage = replacement(root);
        let gate = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(root.join("maintenance/use.lock"))
            .unwrap();
        assert_eq!(change::replace(&prior, &stage), Err(Failure::Busy));
        drop(gate);
        // Failed preflight never published its staged program.
        assert!(!change::pending(root).unwrap());
        assert_eq!(
            Installation::read(root.to_owned()).unwrap().state,
            prior.state
        );
        let stage = replacement(root);
        change::replace(&prior, &stage).unwrap();
        let switched = Installation::read(root.to_owned()).unwrap();
        assert!(change::pending(root).unwrap());
        assert_eq!(prior.state.install_id, switched.state.install_id);
        assert_ne!(prior.state.revision, switched.state.revision);
        assert_eq!(change::settle(&switched, Some(ID)), Err(Failure::Existing));
        let witness = if committed {
            &switched.state.revision
        } else {
            &prior.state.revision
        };
        change::settle(&switched, Some(witness)).unwrap();
        assert!(!change::pending(root).unwrap());
        assert_eq!(
            &Installation::read(root.to_owned()).unwrap().state.revision,
            witness
        );
        assert_eq!(
            fs::read_to_string(root.join(CLI)).unwrap(),
            if committed { "replacement" } else { "owned" }
        );
        assert_eq!(extra.with_file_name("test.js").exists(), !committed);
        assert_eq!(fs::read_to_string(extra).unwrap(), "mine");
        assert!(!stage.exists());
    }
}

#[test]
fn busy_page_or_inventory_blocks_change_and_uninstall_before_deletion() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let stage = prepare(root, false);
    files::commit(&stage, root).unwrap();
    fs::remove_dir(stage).unwrap();
    let install = Installation::read(root.to_owned()).unwrap();
    for path in [
        root.join("versions").join(SLOT).join("app/test.js"),
        root.join(files::OWNED),
        root.join(files::RECORD),
    ] {
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(path)
            .unwrap();
        let files = files::Inventory::read(&install).unwrap();
        assert_eq!(files.check(), Err(Failure::Busy));
        assert_eq!(files.remove(), Err(Failure::Busy));
        drop(lock);
        files.check().unwrap();
        for file in [GUI, CLI, "bin/ivoraige.exe"] {
            assert_eq!(fs::read_to_string(root.join(file)).unwrap(), "owned");
        }
        let page = root.join("versions").join(SLOT).join("app/test.js");
        assert_eq!(fs::read_to_string(page).unwrap(), "owned");
        assert!(root.join("maintenance/use.lock").is_file());
    }
    let files = files::Inventory::read(&install).unwrap();
    let held = files.reserve().unwrap();
    assert!(
        OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(root.join(files::RECORD))
            .is_err()
    );
    files.remove_locked(None, held).unwrap();
}

#[test]
fn late_lock_does_not_block_the_committed_program_and_cleanup_retries() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let stage = prepare(root, false);
    files::commit(&stage, root).unwrap();
    fs::remove_dir(stage).unwrap();
    let prior = Installation::read(root.to_owned()).unwrap();
    let stage = replacement(root);
    change::replace(&prior, &stage).unwrap();
    let active = Installation::read(root.to_owned()).unwrap();
    let page = root.join("versions").join(SLOT).join("app/test.js");
    let lock = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&page)
        .unwrap();
    change::settle(&active, Some(&active.state.revision)).unwrap();
    assert!(!change::pending(root).unwrap());
    assert!(root.join("maintenance/retire.json").exists());
    assert_eq!(fs::read_to_string(root.join(CLI)).unwrap(), "replacement");
    assert_eq!(change::reap(&active), Err(Failure::Busy));
    drop(lock);
    change::reap(&active).unwrap();
    assert!(!page.exists() && !stage.exists());
    assert_eq!(
        Installation::read(root.to_owned()).unwrap().state,
        active.state
    );
}

#[test]
fn repair_can_restore_missing_launchers_and_a_lost_payload() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let stage = prepare(root, false);
    files::commit(&stage, root).unwrap();
    fs::remove_dir(&stage).unwrap();
    fs::remove_file(root.join(GUI)).unwrap();
    fs::remove_file(root.join("versions").join(SLOT).join("app/test.js")).unwrap();
    let prior = Installation::read(root.to_owned()).unwrap();
    let stage = replacement(root);
    change::replace(&prior, &stage).unwrap();
    let new = Installation::read(root.to_owned()).unwrap();
    change::settle(&new, Some(&new.state.revision)).unwrap();
    assert!(root.join(GUI).is_file());
    assert!(
        root.join("versions")
            .join(new.state.active.id)
            .join("app/test.js")
            .is_file()
    );
    assert!(!root.join("versions").join(SLOT).exists());
    assert!(numeric("0.1.10") > numeric("0.1.2"));
}
