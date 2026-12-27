// SPDX-License-Identifier: MIT
//! Keep this layout in step with src/install-plan.mjs and src/host-artifacts.mjs.
use super::{Checked, Dependency, Entries, VERSION, Value, exact, text};
use std::collections::{BTreeMap, HashSet};

pub(super) struct Package<'a> {
    pub asset: Dependency,
    pub files: BTreeMap<&'a str, Option<u64>>,
    pub digests: BTreeMap<&'a str, &'a str>,
}

pub(super) struct Plan<'a> {
    pub packages: Vec<Package<'a>>,
    pub webview2: Option<Dependency>,
}

pub(super) const RUNTIME: &[&str] = &["runtime/node.exe", "runtime/NODE-LICENSE.txt"];
pub(super) const CLI: &[&str] = &[
    "app/package.json",
    "app/package-lock.json",
    "app/LICENSE",
    "app/COPYING",
    "app/COPYING.LESSER",
    "app/src/app.mjs",
    "app/src/mcp.mjs",
    "app/src/windows-installation.mjs",
    "app/src/windows-launch.mjs",
    "app/src/windows-maintenance.mjs",
    "app/src/cli.mjs",
    "app/src/launch.mjs",
    "app/src/web-launch.mjs",
    "app/src/web-assets.mjs",
    "app/scripts/desktop.mjs",
    "app/scripts/desktop-owner.mjs",
    "app/scripts/desktop-stop.mjs",
    "app/scripts/tray.mjs",
    "app/scripts/shell-domain.mjs",
    "app/tray/bridge.mjs",
    "app/dist/dsh.mjs",
    "app/dist/DSH-LICENSE.txt",
    "app/dist/THIRD_PARTY_LICENSES.txt",
    "app/dist/host/win32-x64/ivoraige.node",
];
pub(super) const PAGES: &[&str] = &[
    "app/dist/web/index.html",
    "app/dist/web/app.js",
    "app/dist/web/app.css",
];
pub(super) const DESKTOP: &[&str] = &[
    "app/dist/native/ivoraige-desktop.exe",
    "app/dist/native/DESKTOP-NOTICES.txt",
];
pub(super) const TRAY: &[&str] = &[
    "app/dist/tray/ivoraige-tray.exe",
    "app/dist/tray/ivoraige-settings.exe",
    "app/dist/tray/LicenseRef-Slint-Royalty-free-2.0.md",
    "app/dist/tray/SETTINGS-NOTICES.txt",
];

fn extra(id: &str, path: &str) -> bool {
    match id {
        "pages" => path.starts_with("app/dist/web/"),
        "cli" => {
            path.starts_with("app/src/")
                || path.starts_with("app/node_modules/")
                || path.starts_with("app/docs/")
                || matches!(
                    path,
                    "app/README.md"
                        | "app/README.zh-CN.md"
                        | "app/THIRD_PARTY.md"
                        | "app/CONTRIBUTING.md"
                        | "app/SECURITY.md"
                )
        }
        _ => false,
    }
}

fn safe_part(part: &str) -> bool {
    if part.is_empty()
        || part.encode_utf16().count() > 255
        || part.ends_with(['.', ' '])
        || part.chars().any(|c| c < ' ' || r#"<>:"\|?*"#.contains(c))
    {
        return false;
    }
    let name = part
        .split('.')
        .next()
        .unwrap()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    if matches!(
        name.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return false;
    }
    !name
        .strip_prefix("COM")
        .or_else(|| name.strip_prefix("LPT"))
        .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
}

pub(super) fn number(value: &Value) -> Checked<u64> {
    let n = value.as_f64().ok_or("Expected a numeric component field")?;
    if !(0.0..=9_007_199_254_740_991.0).contains(&n) || n.fract() != 0.0 {
        return Err("Expected a nonnegative safe integer".into());
    }
    Ok(n as u64)
}

fn asset(value: &Value) -> Checked<Dependency> {
    let file = text(&value["file"])?;
    let bytes = number(&value["bytes"])?;
    let sha256 = text(&value["sha256"])?;
    if !(1..=512 * 1024 * 1024).contains(&bytes)
        || sha256.len() != 64
        || !sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("Invalid component length or digest".into());
    }
    Ok(Dependency {
        file: file.into(),
        bytes,
        sha256: sha256.into(),
    })
}

fn dependency(value: &Value, offline: bool) -> Checked<Dependency> {
    exact(value, &["file", "bytes", "sha256", "kind", "version"])?;
    let asset = asset(value)?;
    let file = &asset.file;
    let version = text(&value["version"])?;
    let kind = if offline {
        "standalone"
    } else {
        "bootstrapper"
    };
    if !safe_part(file)
        || !(5..=124).contains(&file.len())
        || !file.as_bytes()[0].is_ascii_alphanumeric()
        || !file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || !file.to_ascii_lowercase().ends_with(".exe")
        || value["kind"] != kind
        || version.split('.').count() != 4
        || !version.split('.').all(|part| {
            (1..=8).contains(&part.len())
                && (part == "0" || !part.starts_with('0'))
                && part.bytes().all(|b| b.is_ascii_digit())
        })
    {
        return Err("Invalid WebView2 installer".into());
    }
    Ok(asset)
}

fn package<'a>(
    value: &'a Value,
    id: &str,
    mandatory: &[&str],
    version: &str,
) -> Checked<Package<'a>> {
    exact(value, &["file", "bytes", "sha256", "files"])?;
    let asset = asset(value)?;
    let members = value["files"]
        .as_array()
        .ok_or("Invalid component members")?;
    if asset.file != format!("ivoraige-{version}-win32-x64-{id}.tgz") || members.len() > 100_000 {
        return Err(format!("Invalid {id} archive").into());
    }
    let mut files = BTreeMap::new();
    let mut digests = BTreeMap::new();
    let mut paths = HashSet::new();
    let mut total = 0;
    for member in members {
        let path = text(&member["path"])?;
        if let Some(value) = member.get("sha256") {
            exact(member, &["path", "bytes", "sha256"])?;
            let digest = text(value)?;
            if digest.len() != 64
                || !digest
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err("Invalid component file digest".into());
            }
            digests.insert(path, digest);
        } else {
            exact(member, &["path", "bytes"])?;
        }
        let size = number(&member["bytes"])?;
        total += size;
        let required = mandatory.contains(&path);
        if path.encode_utf16().count() > 32_767
            || !path.split('/').all(safe_part)
            || !paths.insert(path.to_uppercase())
            || (!required && !extra(id, path))
            || (required && size == 0)
            || total > 2 * 1024 * 1024 * 1024
        {
            return Err(format!("Invalid {id} file or expanded size").into());
        }
        files.insert(path, Some(size));
    }
    if mandatory.iter().any(|p| !files.contains_key(p)) {
        return Err(format!("Missing a required {id} file").into());
    }
    for path in &paths {
        if path
            .match_indices('/')
            .any(|(at, _)| paths.contains(&path[..at]))
        {
            return Err("File/directory conflict in component".into());
        }
    }
    Ok(Package {
        asset,
        files,
        digests,
    })
}

pub(super) fn validate<'a>(
    value: &'a Value,
    offline: bool,
    selection: &Entries,
    now: u128,
) -> Checked<Plan<'a>> {
    for_version(value, offline, selection, now, VERSION)
}

pub(super) fn for_version<'a>(
    value: &'a Value,
    offline: bool,
    selection: &Entries,
    now: u128,
    version: &str,
) -> Checked<Plan<'a>> {
    let purpose = if offline { "offline" } else { "expires" };
    exact(
        value,
        &[
            "product", "format", "version", "platform", "arch", "entries", "assets", purpose,
        ],
    )?;
    if value["product"] != "ivoraige"
        || number(&value["format"])? != 2
        || value["version"] != version
        || value["platform"] != "win32"
        || value["arch"] != "x64"
        || (offline && value["offline"] != true)
        || (!offline && u128::from(number(&value["expires"])?) <= now)
    {
        return Err("Incorrect component identity, purpose or expiration".into());
    }
    exact(&value["entries"], &["web", "desktop", "tray"])?;
    let offered: Entries = serde_json::from_value(value["entries"].clone())?;
    if selection.web && !offered.web
        || selection.desktop && !offered.desktop
        || selection.tray && !offered.tray
    {
        return Err("Select an entry provided by this installer".into());
    }
    let assets = &value["assets"];
    let mut packages = Vec::new();
    let mut ids = Vec::new();
    for (id, required, available, selected) in [
        ("runtime", RUNTIME, true, true),
        ("cli", CLI, true, true),
        (
            "pages",
            PAGES,
            offered.web || offered.desktop,
            selection.web || selection.desktop,
        ),
        ("desktop", DESKTOP, offered.desktop, selection.desktop),
        ("tray", TRAY, offered.tray, selection.tray),
    ] {
        if available {
            ids.push(id);
            let package = package(&assets[id], id, required, version)?;
            if selected {
                packages.push(package);
            }
        }
    }
    let webview2 = if offered.desktop && assets.get("webview2").is_some() {
        ids.push("webview2");
        selection
            .desktop
            .then_some(dependency(&assets["webview2"], offline)?)
    } else {
        None
    };
    exact(assets, &ids)?;
    Ok(Plan { packages, webview2 })
}
