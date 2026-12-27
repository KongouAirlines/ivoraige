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
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{
            HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RegCloseKey, RegOpenKeyExW,
        },
        UI::Shell::{FOLDERID_ProgramFilesX86, KF_FLAG_DEFAULT, SHGetKnownFolderPath},
    },
    core::w,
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
    // Policies is shared between 32- and 64-bit views. Avoid shadowing any
    // app-specific or wildcard policy, including one we cannot inspect.
    [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER]
        .into_iter()
        .all(|root| {
            let mut key = HKEY::default();
            let path = w!(r"SOFTWARE\Policies\Microsoft\Edge\WebView2");
            match unsafe { RegOpenKeyExW(root, path, None, KEY_READ, &mut key) } {
                ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => true,
                ERROR_SUCCESS => {
                    unsafe {
                        let _ = RegCloseKey(key);
                    }
                    false
                }
                _ => false,
            }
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

fn latest(root: &Path) -> Option<([u16; 4], PathBuf)> {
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
    let (number, dir) = fs::read_dir(&app)
        .ok()?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            Some((version(entry.file_name().to_str()?)?, entry.path()))
        })
        .max_by_key(|(v, _)| *v)?;
    // Never downgrade to an older leftover slot when the latest is incomplete.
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

pub fn available(check: bool) -> bool {
    let code = match tauri_runtime_wry::webview_version() {
        Ok(v) => return !v.is_empty() || try_system_runtime(),
        Err(tauri_runtime_wry::wry::Error::WebView2Error(webview2_com::Error::WindowsError(e))) => {
            e.code()
        }
        Err(_) => return false,
    };
    if missing(code) && try_system_runtime() {
        return true;
    }
    if check {
        let _ = writeln!(std::io::stderr().lock(), "0x{:08X}", code.0 as u32);
    }
    false
}

fn try_system_runtime() -> bool {
    if !unconfigured() {
        return false;
    }
    // Obtain the system folder from Windows, never from a caller-supplied
    // ProgramFiles environment variable. take_pwstr releases the COM buffer.
    let Ok(root) =
        (unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramFilesX86, KF_FLAG_DEFAULT, None) })
    else {
        return false;
    };
    let Some((expected, folder)) = latest(Path::new(&webview2_com::take_pwstr(root))) else {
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

    #[test]
    fn selects_newest_system_runtime_and_rejects_broken_latest() {
        let root = env::temp_dir().join(format!("ivoraige WebView2 测试-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let app = root.join(r"Microsoft\EdgeWebView\Application");
        let fill = |dir: &Path| {
            fs::create_dir_all(dir.join(r"EBWebView\x64")).unwrap();
            for file in [
                "msedgewebview2.exe",
                "msedge.dll",
                r"EBWebView\x64\EmbeddedBrowserWebView.dll",
            ] {
                fs::write(dir.join(file), b"test").unwrap();
            }
        };
        fill(&root.join(r"Microsoft\Edge\Application\999.0.1.2"));
        assert_eq!(latest(&root), None);
        for name in ["99.0.1.2", "100.0.1.10", "100.0.1.9", "200.0.1.1 beta"] {
            fill(&app.join(name));
        }
        assert_eq!(
            latest(&root),
            Some(([100, 0, 1, 10], app.join("100.0.1.10")))
        );
        fs::create_dir(app.join("101.0.1.0")).unwrap();
        assert_eq!(latest(&root), None);
        fs::remove_dir_all(&root).unwrap();
    }
}
