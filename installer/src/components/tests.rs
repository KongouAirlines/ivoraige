// SPDX-License-Identifier: MIT
use super::*;
use ed25519_dalek::{Signer, SigningKey, pkcs8::EncodePublicKey};
use flate2::{Compression, write::GzEncoder};
use serde_json::json;
use sha2::{Digest, Sha256};
use tar::{Builder, EntryType, Header};

#[test]
fn local_reuse_requires_signed_file_content_and_never_masks_bad_downloads() -> Checked<()> {
    // Model a destination that accepts a prefix and then runs out of space.
    let mut short = [0; 2];
    let failed =
        archive::copy_contents(b"test".as_slice(), &mut short[..], Into::into).unwrap_err();
    assert_eq!(
        failed.downcast_ref::<StageError>(),
        Some(&StageError::Write)
    );
    let source = tempfile::tempdir()?;
    let prior = tempfile::tempdir()?;
    let src = source.path();
    let mut metadata = fixture(src, false)?;
    for member in metadata["assets"]["runtime"]["files"]
        .as_array_mut()
        .unwrap()
    {
        member["sha256"] = sha256(b"test").into();
    }
    sign(src, &metadata)?;
    stage(src, false, &selection(0), prior.path())?;
    let runtime = src.join(metadata["assets"]["runtime"]["file"].as_str().unwrap());
    fs::remove_file(&runtime)?;
    let try_local = || -> Checked<Staged> {
        stage_from(
            src,
            false,
            &selection(0),
            tempfile::tempdir()?.path(),
            Some(prior.path()),
        )
    };
    assert!(try_local().is_ok());
    fs::write(prior.path().join("runtime/node.exe"), b"edit")?;
    assert_eq!(
        try_local().err().unwrap().downcast_ref::<StageError>(),
        Some(&StageError::NeedArchive)
    );
    fs::write(runtime, b"invalid download")?;
    assert!(
        try_local()
            .err()
            .unwrap()
            .downcast_ref::<StageError>()
            .is_none()
    );
    Ok(())
}

pub(crate) fn signed_cli(src: &Path) -> Checked<Value> {
    let mut catalog = fixture(src, false)?;
    for id in ["runtime", "cli"] {
        for member in catalog["assets"][id]["files"].as_array_mut().unwrap() {
            let bytes: &[u8] = if member["bytes"] == 0 { b"" } else { b"test" };
            member["sha256"] = sha256(bytes).into();
        }
    }
    sign(src, &catalog)?;
    Ok(catalog)
}

#[test]
fn rollback_accepts_only_the_retained_signed_version_and_verified_files() -> Checked<()> {
    let source = tempfile::tempdir()?;
    let saved = tempfile::tempdir()?;
    let src = source.path();
    let mut catalog = signed_cli(src)?;
    stage_from(src, false, &selection(0), saved.path(), None)?;
    // A previously installed local version remains usable after its online
    // offer has expired. An expired download is never staged as an update.
    catalog["expires"] = 1.into();
    sign(src, &catalog)?;
    let receipt = saved.path().join("catalog.json");
    fs::copy(src.join("current.json"), &receipt)?;
    let attempt = |version, bits| -> Checked<Staged> {
        restore(
            src,
            saved.path(),
            version,
            &selection(bits),
            Some(tempfile::tempdir()?.path()),
        )
    };
    assert!(stage(src, false, &selection(0), tempfile::tempdir()?.path()).is_err());
    assert_eq!(attempt(VERSION, 0)?.setup["version"], VERSION);
    // A valid installed copy cannot fix a write failure at the destination.
    let blocked = tempfile::tempdir()?;
    fs::create_dir_all(blocked.path().join("runtime/node.exe"))?;
    let error = restore(
        src,
        saved.path(),
        VERSION,
        &selection(0),
        Some(blocked.path()),
    )
    .err()
    .unwrap();
    assert_eq!(error.downcast_ref::<StageError>(), Some(&StageError::Write));
    assert!(attempt("0.0.0", 0).is_err());
    assert!(attempt(VERSION, 2).is_err());
    let node = saved.path().join("runtime/node.exe");
    fs::write(&node, b"edit")?;
    assert_eq!(
        attempt(VERSION, 0)
            .err()
            .unwrap()
            .downcast_ref::<StageError>(),
        Some(&StageError::NeedArchive)
    );
    fs::write(&node, b"test")?;
    let mut envelope: Value = serde_json::from_slice(&fs::read(&receipt)?)?;
    envelope["signature"] = BASE64_STANDARD.encode([0; 64]).into();
    fs::write(receipt, envelope.to_string())?;
    assert!(attempt(VERSION, 0).is_err());
    Ok(())
}

fn selection(bits: usize) -> Entries {
    Entries {
        web: bits & 1 != 0,
        desktop: bits & 2 != 0,
        tray: bits & 4 != 0,
    }
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

// Only synthetic files and a disposable test key. No release inputs.
fn sign(root: &Path, value: &Value) -> Checked<()> {
    let key = SigningKey::from_bytes(&[0x37; 32]);
    let pem = BASE64_STANDARD.encode(key.verifying_key().to_public_key_der()?);
    let setup = json!({
        "product": "ivoraige", "format": 2, "version": VERSION, "channel": {
            "manifest": "http://127.0.0.1:8899/test/current.json",
            "publicKey": format!("-----BEGIN PUBLIC KEY-----\n{pem}\n-----END PUBLIC KEY-----\n")
        }
    });
    let payload = serde_json::to_vec(value)?;
    let envelope = json!({
        "payload": BASE64_STANDARD.encode(&payload),
        "signature": BASE64_STANDARD.encode(key.sign(&payload).to_bytes())
    });
    let name = if value["offline"] == true {
        "offline.json"
    } else {
        "current.json"
    };
    fs::write(root.join("setup.json"), setup.to_string())?;
    fs::write(root.join(name), envelope.to_string())?;
    Ok(())
}

fn append(tar: &mut Builder<Vec<u8>>, path: &str, kind: EntryType, content: &[u8]) -> Checked<()> {
    let mut header = Header::new_ustar();
    header.set_size(content.len() as u64);
    header.set_entry_type(kind);
    header.set_path(path)?;
    if kind.is_hard_link() || kind.is_symlink() {
        header.set_link_name("elsewhere")?;
    }
    header.set_cksum();
    tar.append(&header, content)?;
    Ok(())
}

fn compress(data: &[u8]) -> Checked<Vec<u8>> {
    use std::io::Write;
    let mut gzip = GzEncoder::new(vec![], Compression::fast());
    gzip.write_all(data)?;
    Ok(gzip.finish()?)
}

fn fixture(root: &Path, offline: bool) -> Checked<Value> {
    let mut assets = json!({});
    for (id, required) in [
        ("runtime", plan::RUNTIME),
        ("cli", plan::CLI),
        ("pages", plan::PAGES),
        ("desktop", plan::DESKTOP),
        ("tray", plan::TRAY),
    ] {
        let mut tar = Builder::new(vec![]);
        let mut files = Vec::new();
        if id == "cli" {
            append(&mut tar, "app/src/", EntryType::Directory, &[])?;
            let long = format!("app/node_modules/{}空目录/t.mjs", "nested/".repeat(45));
            tar.append_pax_extensions([("path", long.as_bytes()), ("size", b"0")])?;
            append(&mut tar, "t.mjs", EntryType::Regular, &[])?;
            files.push(json!({"path":long, "bytes":0}));
        }
        for &path in required {
            append(&mut tar, path, EntryType::Regular, b"test")?;
            files.push(json!({"path":path,"bytes":4}));
        }
        let bytes = compress(&tar.into_inner()?)?;
        let name = format!("ivoraige-{VERSION}-win32-x64-{id}.tgz");
        fs::write(root.join(&name), &bytes)?;
        assets[id] =
            json!({"file":name, "bytes":bytes.len(), "sha256":sha256(&bytes), "files":files});
    }
    let kind = if offline {
        "standalone"
    } else {
        "bootstrapper"
    };
    assets["webview2"] = json!({
        "file":"MicrosoftRuntime.exe","kind":kind,"version":"1.2.3.4",
        "bytes":4, "sha256":sha256(b"test")
    });
    let mut catalog = json!({
        "product":"ivoraige", "format":2, "version":VERSION, "platform":"win32", "arch":"x64",
        "entries":selection(7), "assets":assets
    });
    if offline {
        catalog["offline"] = json!(true);
    } else {
        catalog["expires"] = json!(now(false)? + 60_000);
    }
    sign(root, &catalog)?;
    Ok(catalog)
}

#[test]
fn authenticated_selection_and_consent_are_independent() -> Checked<()> {
    for offline in [false, true] {
        let root = tempfile::tempdir()?;
        let src = root.path();
        let catalog = fixture(src, offline)?;
        for n in 0..8 {
            let selected = selection(n);
            let out = tempfile::tempdir()?;
            let result = stage(src, offline, &selected, out.path())?;
            for (file, expected) in [
                (plan::RUNTIME[0], true),
                (plan::CLI[0], true),
                (plan::PAGES[0], selected.web || selected.desktop),
                (plan::DESKTOP[0], selected.desktop),
                (plan::TRAY[1], selected.tray),
            ] {
                assert_eq!(result.files.iter().any(|path| path == file), expected);
                assert_eq!(out.path().join(file).is_file(), expected);
            }
            assert_eq!(result.webview2.is_some(), selected.desktop);
            assert!(stage(src, offline, &selected, out.path()).is_err());
        }
        let installer = src.join("MicrosoftRuntime.exe");
        let selected = webview2(src, offline)?;
        assert!(selected.verify(src).is_err());
        fs::write(&installer, b"fail")?;
        assert!(selected.verify(src).is_err());
        fs::write(&installer, b"test")?;
        // Resume only re-opens the signed catalog and the Microsoft dependency.
        fs::remove_file(src.join(text(&catalog["assets"]["desktop"]["file"])?))?;
        assert_eq!(webview2(src, offline)?.verify(src)?, installer);
        let out = tempfile::tempdir()?;
        assert!(stage(src, offline, &selection(0), out.path()).is_ok());
        assert!(stage(src, offline, &selection(2), tempfile::tempdir()?.path()).is_err());
    }
    Ok(())
}

#[test]
fn rejects_changed_signatures_expiration_identity_and_invalid_component_boundaries() -> Checked<()>
{
    let root = tempfile::tempdir()?;
    let src = root.path();
    let mut catalog = fixture(src, false)?;
    let mut envelope = json(&src.join("current.json"), 100_000)?;
    envelope["signature"] = json!(BASE64_STANDARD.encode([0; 64]));
    fs::write(src.join("current.json"), envelope.to_string())?;
    assert!(webview2(src, false).is_err());
    let now = now(false)?;
    let mut reduced = catalog.clone();
    reduced["entries"]["web"] = json!(false);
    reduced["assets"]
        .as_object_mut()
        .unwrap()
        .remove("webview2");
    assert!(plan::validate(&reduced, false, &selection(1), now).is_err());
    assert!(
        plan::validate(&reduced, false, &selection(2), now)?
            .webview2
            .is_none()
    );
    reduced["assets"]["mineru"] = json!({});
    assert!(plan::validate(&reduced, false, &selection(0), now).is_err());
    assert!(plan::validate(&catalog, true, &selection(0), now).is_err());
    for (path, replacement) in [
        ("/version", json!(format!("{VERSION}-other"))),
        ("/product", json!("other")),
        ("/format", json!(1)),
        ("/arch", json!("arm64")),
        ("/platform", json!("linux")),
        ("/expires", json!(now)),
        ("/assets/tray/files", json!([])),
        ("/assets/runtime/bytes", json!(536870913)),
        ("/assets/desktop/sha256", json!("A".repeat(64))),
        ("/assets/webview2/file", json!("COM1.exe")),
        ("/assets/webview2/kind", json!("standalone")),
        ("/assets/cli/files/1/bytes", json!(0)),
        ("/assets/cli/files/0/bytes", json!(2147483648u64)),
    ] {
        let mut invalid = catalog.clone();
        *invalid.pointer_mut(path).unwrap() = replacement;
        assert!(
            plan::validate(&invalid, false, &selection(0), now).is_err(),
            "{path}"
        );
    }
    for path in [
        "app/src/..",
        "app/src/../escape",
        "app/src/a:b",
        "app/src/x.",
        "app/src/COM¹.js",
        "app/src/AUX .js",
        "app/src\\escape",
        "app/src/APP.MJS",
        "app/src/cli.mjs/x",
        "app//src/x",
        "app/dist/web/a",
        "/absolute",
        "C:/volume",
    ] {
        catalog["assets"]["cli"]["files"][0]["path"] = json!(path);
        assert!(
            plan::validate(&catalog, false, &selection(0), now).is_err(),
            "{path}"
        );
    }
    Ok(())
}

#[test]
fn archive_entries_cannot_override_the_signed_inventory() -> Checked<()> {
    let root = tempfile::tempdir()?;
    let src = root.path();
    let mut catalog = fixture(src, true)?;
    let target = src.join(text(&catalog["assets"]["runtime"]["file"])?);
    for case in [
        "symlink",
        "hardlink",
        "duplicate",
        "extra",
        "dir",
        "missing",
        "size",
        "escape",
        "tail",
        "corrupt",
        "short",
        "hash",
    ] {
        let path = plan::RUNTIME[0];
        let mut tar = Builder::new(vec![]);
        match case {
            "symlink" => append(&mut tar, path, EntryType::Symlink, &[])?,
            "hardlink" => append(&mut tar, path, EntryType::Link, &[])?,
            "duplicate" => append(&mut tar, path, EntryType::Regular, b"test")?,
            "extra" => append(&mut tar, "runtime/extra", EntryType::Regular, b"test")?,
            "dir" => append(&mut tar, "runtime/extra/", EntryType::Directory, &[])?,
            "size" => append(&mut tar, path, EntryType::Regular, b"wrong")?,
            "escape" => tar.append_pax_extensions([("path", b"../escape".as_slice())])?,
            _ => {}
        }
        if case != "missing" {
            append(&mut tar, path, EntryType::Regular, b"test")?;
        }
        append(&mut tar, plan::RUNTIME[1], EntryType::Regular, b"test")?;
        let mut raw = tar.into_inner()?;
        if case == "tail" {
            raw.extend_from_slice(b"extra");
        }
        let mut bytes = compress(&raw)?;
        if case == "corrupt" {
            *bytes.last_mut().unwrap() ^= 1;
        }
        let asset = &mut catalog["assets"]["runtime"];
        asset["bytes"] = json!(bytes.len() + usize::from(case == "short"));
        asset["sha256"] = json!(if case == "hash" {
            "0".repeat(64)
        } else {
            sha256(&bytes)
        });
        fs::write(&target, bytes)?;
        sign(src, &catalog)?;
        let output = tempfile::tempdir_in(src)?;
        assert!(
            stage(src, true, &selection(0), output.path()).is_err(),
            "{case}"
        );
        assert!(!src.join("escape").exists());
    }
    Ok(())
}

#[test]
#[ignore = "requires an ephemeral Node-built offline kit"]
fn stages_real_node_archives_without_executing_them() -> Checked<()> {
    let source = PathBuf::from(
        std::env::var_os("IVORAIGE_TEST_COMPONENTS").ok_or("Set IVORAIGE_TEST_COMPONENTS")?,
    );
    let output = tempfile::tempdir()?;
    let staged = stage(&source, true, &selection(7), output.path())?;
    for file in &staged.files {
        assert!(output.path().join(file).is_file());
    }
    println!("Staged {} files", staged.files.len());
    Ok(())
}
