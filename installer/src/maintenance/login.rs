// SPDX-License-Identifier: MIT
//! The machine registration cannot grant authority to change a different
//! user's sign-in shortcut. Only the initiating HKCU can replay this choice.
use super::{Failure, Result, security::wide, session};
use ivoraige_setup::Installation;
use std::{ffi::OsStr, path::Path, ptr::null_mut};
use windows_sys::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{
            HKEY_CURRENT_USER, REG_BINARY, RRF_RT_REG_BINARY, RegDeleteKeyValueW, RegGetValueW,
            RegSetKeyValueW,
        },
    },
    core::w,
};

pub(super) fn plan(root: &Path, action: &str) -> Result {
    let installation = Installation::read(root.to_owned()).map_err(|_| Failure::Existing)?;
    let state = installation.state;
    let name = wide(OsStr::new(&format!("LoginChange-{}", state.install_id)));
    let key = w!("Software\\ivoraige");
    // Fixed-length, validated revision and a single bit. No command lines,
    // account identifiers or paths from a registry value are executable.
    let mut data = [0u8; 37];
    if action != "login-apply" {
        data[..36].copy_from_slice(state.revision.as_bytes());
        data[36] = u8::from(action == "login-plan-add");
        let code = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key,
                name.as_ptr(),
                REG_BINARY,
                data.as_ptr().cast(),
                data.len() as u32,
            )
        };
        return if code == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(Failure::Session)
        };
    }
    let mut size = data.len() as u32;
    let code = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            name.as_ptr(),
            RRF_RT_REG_BINARY,
            null_mut(),
            data.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if code == ERROR_FILE_NOT_FOUND {
        return Ok(()); // Already applied or this is a different user's session.
    }
    if code != ERROR_SUCCESS || size != 37 || data[36] > 1 {
        return Err(Failure::Session);
    }
    if &data[..36] != state.revision.as_bytes() {
        return Ok(());
    }
    let mode = if data[36] == 1 {
        "--setup-login"
    } else {
        "--remove-login"
    };
    // A conflicting shortcut belongs to its creator. Report it once and
    // retire the intent so it cannot trap the next maintenance operation.
    let applied = session::start(root, Some(mode));
    let code = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, name.as_ptr()) };
    if code != ERROR_SUCCESS {
        return Err(Failure::Session);
    }
    applied
}
