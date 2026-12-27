// SPDX-License-Identifier: MIT
//! Use the normal Evergreen loader first. Some Windows Sandbox images have
//! a serviced WebView2 runtime but no registration visible to the loader.
use std::{
    env, fs,
    io::Write,
    os::windows::fs::MetadataExt,
    path::{Component, Path, PathBuf, Prefix},
    process::Command,
    sync::OnceLock,
};
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, WIN32_ERROR},
        System::Registry::{
            HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_NOEXPAND, RRF_RT_ANY, RegGetValueW,
        },
        UI::Shell::{FOLDERID_ProgramFilesX86, KF_FLAG_DEFAULT, SHGetKnownFolderPath},
    },
    core::HSTRING,
};

const FOLDER: &str = "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";
static SELECTED: OnceLock<()> = OnceLock::new();

pub fn isolate_owner(command: &mut Command) {
    // Only remove our own process-local override. Preserve the caller's.
    if SELECTED.get().is_some() {
        command.env_remove(FOLDER);
    }
}

fn unconfigured() -> bool {
    if [
        FOLDER,
        "WEBVIEW2_CHANNEL_SEARCH_KIND",
        "WEBVIEW2_RELEASE_CHANNELS",
        "WEBVIEW2_RELEASE_CHANNEL_PREFERENCE",
    ]
    .iter()
    .any(|key| env::var_os(key).is_some())
    {
        return false;
    }
    let Ok(exe) = env::current_exe() else {
        return false;
    };
    let Some(name) = exe.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    // Policies is shared between 32- and 64-bit views. Check only settings
    // that select the runtime, without reading other applications' values.
    [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER]
        .into_iter()
        .all(|root| {
            no_runtime_policy(name, |key, app| {
                let path =
                    HSTRING::from(format!(r"SOFTWARE\Policies\Microsoft\Edge\WebView2\{key}"));
                unsafe {
                    RegGetValueW(
                        root,
                        &path,
                        &HSTRING::from(app),
                        RRF_RT_ANY | RRF_NOEXPAND,
                        None,
                        None,
                        None,
                    )
                }
            })
        })
}

fn no_runtime_policy(exe: &str, query: impl Fn(&str, &str) -> WIN32_ERROR) -> bool {
    // WebView2 resolves overrides by application ID, executable, then wildcard.
    // Only a missing key or value is conclusive. Never override on access denial.
    [
        "BrowserExecutableFolder",
        "ChannelSearchKind",
        "ReleaseChannels",
        "ReleaseChannelPreference",
    ]
    .into_iter()
    .all(|key| {
        ["org.ivoraige.desktop", exe, "*"]
            .into_iter()
            .all(|app| matches!(query(key, app), ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND))
    })
}

fn version(name: &str) -> Option<[u16; 4]> {
    let mut parts = name.split('.');
    let mut numbers = [0; 4];
    for n in &mut numbers {
        let s = parts.next()?;
        if !s.bytes().all(|b| b.is_ascii_digit()) || (s.len() > 1 && s.starts_with('0')) {
            return None;
        }
        *n = s.parse().ok()?;
    }
    (numbers[0] != 0 && parts.next().is_none()).then_some(numbers)
}

fn plain(path: &Path, directory: bool) -> bool {
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    fs::symlink_metadata(path).is_ok_and(|m| {
        m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            && if directory {
                m.is_dir()
            } else {
                m.is_file() && m.len() > 0
            }
    })
}

fn shared_runtime(root: &Path, loaded: Option<&str>) -> Option<([u16; 4], PathBuf)> {
    if !root.is_absolute()
        || !matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
    {
        return None;
    }
    let app = root.join(r"Microsoft\EdgeWebView\Application");
    // Check parents before traversing them, including junctions.
    if !app
        .ancestors()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .all(|dir| plain(dir, true))
    {
        return None;
    }
    // An update can stage a newer directory before the loader switches over.
    // For a working default loader verify the exact version it selected.
    let (number, dir) = if let Some(name) = loaded {
        (version(name)?, app.join(name))
    } else {
        // Never downgrade to an older leftover slot when the latest is incomplete.
        fs::read_dir(&app)
            .ok()?
            .filter_map(|entry| {
                let entry = entry.ok()?;
                Some((version(entry.file_name().to_str()?)?, entry.path()))
            })
            .max_by_key(|(v, _)| *v)?
    };
    if !plain(&dir, true)
        || !plain(&dir.join("msedgewebview2.exe"), false)
        || !plain(&dir.join("msedge.dll"), false)
        || !plain(&dir.join("EBWebView"), true)
        || !plain(&dir.join(r"EBWebView\x64"), true)
        || !plain(
            &dir.join(r"EBWebView\x64\EmbeddedBrowserWebView.dll"),
            false,
        )
    {
        return None;
    }
    Some((number, dir))
}

fn missing(code: windows::core::HRESULT) -> bool {
    code == ERROR_FILE_NOT_FOUND.to_hresult() || code == ERROR_PATH_NOT_FOUND.to_hresult()
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Probe {
    Launch,
    User,
    Machine,
}

pub fn available(probe: Probe) -> bool {
    resolve(
        probe,
        tauri_runtime_wry::webview_version(),
        system_root,
        unconfigured,
    )
}

fn resolve(
    probe: Probe,
    result: Result<String, tauri_runtime_wry::wry::Error>,
    root: impl FnOnce() -> Option<PathBuf>,
    allow_override: impl FnOnce() -> bool,
) -> bool {
    let failure = match result {
        Ok(v) if !v.is_empty() => {
            // A working runtime in the installing administrator's profile
            // alone is insufficient for a machine-wide installation.
            return probe != Probe::Machine
                || root().is_some_and(|r| shared_runtime(&r, Some(&v)).is_some());
        }
        Ok(_) => None,
        Err(tauri_runtime_wry::wry::Error::WebView2Error(webview2_com::Error::WindowsError(e))) => {
            Some(e.code())
        }
        Err(_) => return false,
    };
    if failure.is_none_or(missing) && allow_override() && root().is_some_and(|r| try_override(&r)) {
        return true;
    }
    if probe != Probe::Launch
        && let Some(code) = failure
    {
        let _ = writeln!(std::io::stderr().lock(), "0x{:08X}", code.0 as u32);
    }
    false
}

fn system_root() -> Option<PathBuf> {
    // Obtain the system folder from Windows, never from a caller-supplied
    // ProgramFiles environment variable. take_pwstr releases the COM buffer.
    let root =
        unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramFilesX86, KF_FLAG_DEFAULT, None) }.ok()?;
    Some(PathBuf::from(webview2_com::take_pwstr(root)))
}

fn try_override(root: &Path) -> bool {
    let Some((expected, folder)) = shared_runtime(root, None) else {
        return false;
    };
    // Before owner creation, threads and Tauri. Both Wry version detection
    // and control creation use the same WebView2 loader in this process.
    unsafe { env::set_var(FOLDER, folder) };
    let _ = SELECTED.set(());
    tauri_runtime_wry::webview_version().is_ok_and(|v| version(&v) == Some(expected))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_missing_file_or_path_can_retry_after_a_loader_error() {
        use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_PRODUCT_UNINSTALLED};
        assert!(missing(ERROR_FILE_NOT_FOUND.to_hresult()));
        assert!(missing(ERROR_PATH_NOT_FOUND.to_hresult()));
        assert!(!missing(ERROR_ACCESS_DENIED.to_hresult()));
        assert!(!missing(ERROR_PRODUCT_UNINSTALLED.to_hresult()));
    }

    #[test]
    fn runtime_policy_is_scoped_to_this_app_and_failures_do_not_override() {
        use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_SUCCESS};
        let exe = "ivoraige-desktop.exe";
        let clear = |key, app| {
            no_runtime_policy(exe, |k, id| {
                if (k, id) == (key, app) {
                    ERROR_SUCCESS
                } else {
                    ERROR_FILE_NOT_FOUND
                }
            })
        };
        assert!(no_runtime_policy(exe, |_, _| ERROR_FILE_NOT_FOUND));
        assert!(clear("BrowserExecutableFolder", "other.exe"));
        assert!(clear("UserDataFolder", exe));
        assert!(!clear("BrowserExecutableFolder", exe));
        assert!(!clear("ChannelSearchKind", "*"));
        assert!(!clear("ReleaseChannels", "org.ivoraige.desktop"));
        assert!(!clear("ReleaseChannelPreference", exe));
        assert!(!no_runtime_policy(exe, |_, _| ERROR_ACCESS_DENIED));
    }

    #[test]
    fn four_decimal_components_only() {
        assert_eq!(version("159.0.4402.78"), Some([159, 0, 4402, 78]));
        for bad in [
            "",
            "0.0.0.0",
            "159.0.44",
            "159.0.44.2.0",
            "1.+2.3.4",
            "01.2.3.4",
            "1.2.3.4 beta",
            "1.2.3.4\\foo",
            "../0.0.0.0",
        ] {
            assert_eq!(version(bad), None);
        }
    }

    fn fill(dir: &Path) {
        fs::create_dir_all(dir.join(r"EBWebView\x64")).unwrap();
        for file in [
            "msedgewebview2.exe",
            "msedge.dll",
            r"EBWebView\x64\EmbeddedBrowserWebView.dll",
        ] {
            fs::write(dir.join(file), b"test").unwrap();
        }
    }

    #[test]
    fn machine_probe_requires_a_shared_copy_but_never_overrides_a_working_loader() {
        let root =
            env::temp_dir().join(format!("ivoraige WebView2 machine-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let loaded = "159.0.4402.78";
        let check = |probe| {
            resolve(
                probe,
                Ok(loaded.into()),
                || Some(root.clone()),
                || panic!("no override"),
            )
        };
        fill(
            &root
                .join(r"Profile\Microsoft\EdgeWebView\Application")
                .join(loaded),
        );
        assert!(check(Probe::User));
        assert!(!check(Probe::Machine));
        let app = root.join(r"Microsoft\EdgeWebView\Application");
        fill(&app.join("160.0.1.1"));
        assert!(!check(Probe::Machine));
        fill(&app.join(loaded));
        assert!(check(Probe::Machine));
        assert!(!resolve(
            Probe::Machine,
            Ok(String::new()),
            || panic!("policy blocks fallback"),
            || false
        ));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn selects_newest_system_runtime_and_rejects_broken_latest() {
        let root = env::temp_dir().join(format!("ivoraige WebView2 测试-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let app = root.join(r"Microsoft\EdgeWebView\Application");
        fill(&root.join(r"Microsoft\Edge\Application\999.0.1.2"));
        assert_eq!(shared_runtime(&root, None), None);
        for name in ["99.0.1.2", "100.0.1.10", "100.0.1.9", "200.0.1.1 beta"] {
            fill(&app.join(name));
        }
        assert_eq!(
            shared_runtime(&root, None),
            Some(([100, 0, 1, 10], app.join("100.0.1.10")))
        );
        fs::create_dir(app.join("101.0.1.0")).unwrap();
        assert_eq!(shared_runtime(&root, None), None);
        fs::remove_dir_all(&root).unwrap();
    }
}
