// SPDX-License-Identifier: MIT
use super::{Installation, Result, Scope};
use std::path::PathBuf;

pub(super) struct Registration {
    pub(super) location: PathBuf,
    pub(super) id: String,
}

pub(super) fn discover_with(
    scope: Scope,
    lookup: impl FnOnce(Scope) -> Result<Option<Registration>>,
) -> Result<Option<Installation>> {
    let Some(reg) = lookup(scope)? else {
        return Ok(None);
    };
    let installation = Installation::read(reg.location)?;
    if installation.state.scope != scope || installation.state.install_id != reg.id {
        return Err("Registration does not match the installation");
    }
    Ok(Some(installation))
}

/// Ok(None) means the key is absent. An inaccessible, incomplete or mismatched
/// registration is a distinct error. A match is not proof of a running app.
#[cfg(windows)]
pub fn discover(scope: Scope) -> Result<Option<Installation>> {
    discover_with(scope, windows::lookup)
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{mem::size_of_val, ptr::null_mut};
    use windows_sys::{
        Win32::{
            Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS},
            System::Registry::{
                HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE, KEY_WOW64_64KEY,
                RRF_NOEXPAND, RRF_RT_REG_SZ, RegCloseKey, RegGetValueW, RegOpenKeyExW,
            },
        },
        core::w,
    };

    fn text(key: HKEY, name: *const u16) -> Result<String> {
        // One bounded UTF-16 read, including the terminator. Never expand REG_EXPAND_SZ.
        let mut value = vec![0u16; 32_768];
        let mut bytes = size_of_val(value.as_slice()) as u32;
        let rc = unsafe {
            RegGetValueW(
                key,
                null_mut(),
                name,
                RRF_RT_REG_SZ | RRF_NOEXPAND,
                null_mut(),
                value.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if rc != ERROR_SUCCESS || bytes < 4 || bytes % 2 != 0 {
            return Err("Missing or invalid installation registration value");
        }
        let value = &value[..bytes as usize / 2 - 1];
        if value.contains(&0) {
            return Err("Embedded null in installation registration");
        }
        String::from_utf16(value).map_err(|_| "Invalid installation registration text")
    }

    pub(super) fn lookup(scope: Scope) -> Result<Option<Registration>> {
        let hive = match scope {
            Scope::User => HKEY_CURRENT_USER,
            Scope::Machine => HKEY_LOCAL_MACHINE,
        };
        let mut key = null_mut();
        let rc = unsafe {
            RegOpenKeyExW(
                hive,
                w!(r"Software\ivoraige\Install"),
                0,
                KEY_QUERY_VALUE | KEY_WOW64_64KEY,
                &mut key,
            )
        };
        match rc {
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => return Ok(None),
            ERROR_SUCCESS => {}
            _ => return Err("Cannot read installation registration"),
        }
        let location = text(key, w!("InstallLocation"));
        let id = text(key, w!("InstallId"));
        unsafe { RegCloseKey(key) };
        Ok(Some(Registration {
            location: location?.into(),
            id: id?,
        }))
    }
}
