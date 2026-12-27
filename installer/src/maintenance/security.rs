// SPDX-License-Identifier: MIT
//! Check the chosen directory without changing permissions on an existing one.
use super::{Failure, Result};
use ivoraige_setup::Scope;
use std::{
    ffi::{OsStr, c_void},
    fs,
    io::ErrorKind,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, Prefix},
    ptr::{addr_of_mut, null_mut},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GENERIC_ALL, GENERIC_WRITE, HANDLE, LocalFree},
    Security::{
        ACCESS_ALLOWED_ACE, ACE_HEADER,
        Authorization::{ConvertStringSidToSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT},
        CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, EqualSid, GetAce, GetTokenInformation,
        INHERIT_ONLY_ACE, IsValidAcl, IsValidSid, IsWellKnownSid, OBJECT_INHERIT_ACE,
        OWNER_SECURITY_INFORMATION, PSID, TOKEN_QUERY, TOKEN_USER, TokenUser,
        WinBuiltinAdministratorsSid, WinCreatorOwnerSid, WinLocalSystemSid,
    },
    Storage::FileSystem::{
        DELETE, FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_DELETE_CHILD, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, FILE_WRITE_ATTRIBUTES, FILE_WRITE_EA, GetDriveTypeW,
        GetFinalPathNameByHandleW, VOLUME_NAME_NONE, WRITE_DAC, WRITE_OWNER,
    },
    System::{
        SystemServices::{ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE},
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};
use windows_sys::core::w;

pub struct Handle(pub HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

pub struct Local(pub *mut c_void);
impl Drop for Local {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}

pub fn sid(text: *const u16) -> Result<Local> {
    let mut value = null_mut();
    if unsafe { ConvertStringSidToSidW(text, &mut value) } == 0 {
        return Err(Failure::Session);
    }
    Ok(Local(value))
}

pub fn token(access: u32) -> Result<Handle> {
    let mut handle = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), access, &mut handle) } == 0 {
        return Err(Failure::Session);
    }
    Ok(Handle(handle))
}

pub fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

pub struct UserSid(Vec<usize>);
impl UserSid {
    pub fn read(token: &Handle) -> Result<Self> {
        // Includes TOKEN_USER and the largest possible SID with native alignment.
        let mut bytes = vec![0usize; 32];
        let mut len = 0;
        if unsafe {
            GetTokenInformation(
                token.0,
                TokenUser,
                bytes.as_mut_ptr().cast(),
                size_of_val(bytes.as_slice()) as u32,
                &mut len,
            )
        } == 0
        {
            return Err(Failure::Session);
        }
        Ok(Self(bytes))
    }

    pub fn as_ptr(&self) -> PSID {
        unsafe { (*self.0.as_ptr().cast::<TOKEN_USER>()).User.Sid }
    }
}

// Shared executables must be protected against replacement by a regular
// account. A user installation also permits its own user to maintain it.
struct Principals {
    installer: Local,
    user: Option<UserSid>,
}

impl Principals {
    fn new(scope: Scope) -> Result<Self> {
        let installer = sid(w!(
            "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
        ))?;
        let user = if scope == Scope::User {
            Some(UserSid::read(&token(TOKEN_QUERY)?)?)
        } else {
            None
        };
        Ok(Self { installer, user })
    }

    unsafe fn trusted(&self, who: PSID) -> bool {
        unsafe {
            !who.is_null()
                && IsValidSid(who) != 0
                && (IsWellKnownSid(who, WinBuiltinAdministratorsSid) != 0
                    || IsWellKnownSid(who, WinLocalSystemSid) != 0
                    || EqualSid(who, self.installer.0) != 0
                    || self
                        .user
                        .as_ref()
                        .is_some_and(|buf| EqualSid(who, buf.as_ptr()) != 0))
        }
    }

    fn check(&self, dir: &Path, leaf: bool) -> Result {
        let mut owner = null_mut();
        let mut acl = null_mut();
        let mut descriptor = null_mut();
        let path = wide(dir.as_os_str());
        // The system owns the layout of the descriptor and its ACEs. The
        // allocation is held until every borrowed SID has been checked.
        unsafe {
            if GetNamedSecurityInfoW(
                path.as_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                null_mut(),
                &mut acl,
                null_mut(),
                &mut descriptor,
            ) != 0
            {
                return Err(Failure::Location);
            }
            let _descriptor = Local(descriptor);
            if acl.is_null() || IsValidAcl(acl) == 0 || !self.trusted(owner) {
                return Err(Failure::Location);
            }
            let mut writes =
                GENERIC_ALL | GENERIC_WRITE | FILE_DELETE_CHILD | WRITE_DAC | WRITE_OWNER;
            if dir.parent().is_some() {
                writes |= DELETE;
            }
            if leaf {
                writes |=
                    FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA;
            }
            for index in 0..(*acl).AceCount {
                let mut raw = null_mut();
                if GetAce(acl, u32::from(index), &mut raw) == 0 || raw.is_null() {
                    return Err(Failure::Location);
                }
                let header = &*raw.cast::<ACE_HEADER>();
                let kind = u32::from(header.AceType);
                let flags = u32::from(header.AceFlags);
                let inherit_only = flags & INHERIT_ONLY_ACE != 0;
                // An ACE limited to children does not grant rights on an
                // ancestor, but will apply to the new program or its files.
                let affects_children =
                    leaf && flags & (CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE) != 0;
                if kind == ACCESS_DENIED_ACE_TYPE || (inherit_only && !affects_children) {
                    continue;
                }
                if kind != ACCESS_ALLOWED_ACE_TYPE
                    || usize::from(header.AceSize) < size_of::<ACCESS_ALLOWED_ACE>()
                {
                    return Err(Failure::Location);
                }
                let entry = raw.cast::<ACCESS_ALLOWED_ACE>();
                let sid = addr_of_mut!((*entry).SidStart).cast();
                // CREATOR OWNER becomes the creator of each new object.
                // Only trusted accounts can create files in this directory.
                if (*entry).Mask & writes != 0
                    && !self.trusted(sid)
                    && !(inherit_only && IsWellKnownSid(sid, WinCreatorOwnerSid) != 0)
                {
                    return Err(Failure::Location);
                }
            }
        }
        Ok(())
    }
}

// SUBST can present a directory on a fixed disk as a drive. Only an actual
// volume root has no hidden ancestors and can safely omit DELETE above.
fn check_drive(drive: &OsStr) -> Result {
    if unsafe { GetDriveTypeW(wide(drive).as_ptr()) } != 3 {
        // DRIVE_FIXED
        return Err(Failure::Location);
    }
    let handle = fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(drive)
        .map_err(|_| Failure::Location)?;
    // With the volume name removed, a normalized root is just "\" and NUL.
    let mut path = [0u16; 2];
    let len = unsafe {
        GetFinalPathNameByHandleW(
            handle.as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            VOLUME_NAME_NONE,
        )
    };
    if len != 1 || path[0] != b'\\' as u16 {
        return Err(Failure::Location);
    }
    Ok(())
}

pub fn location(root: &Path, scope: Scope) -> Result {
    let mut parts = root.components();
    if !matches!(parts.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        || !matches!(parts.next(), Some(Component::RootDir))
        || parts.clone().next().is_none()
        || !parts.all(|part| matches!(part, Component::Normal(_)))
    {
        return Err(Failure::Location);
    }
    let text = root.to_str().ok_or(Failure::Location)?;
    if text[3..].split(['\\', '/']).any(|s| {
        s.is_empty() || s.ends_with(['.', ' ']) || s.contains([':', '"', '?', '*', '|', '<', '>'])
    }) {
        return Err(Failure::Location);
    }
    check_drive(OsStr::new(&text[..3]))?;
    let trusted = Principals::new(scope)?;
    for dir in root.ancestors().collect::<Vec<_>>().into_iter().rev() {
        match fs::symlink_metadata(dir) {
            Ok(meta)
                if meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 =>
            {
                trusted.check(dir, dir == root)?
            }
            Err(e) if e.kind() == ErrorKind::NotFound => break,
            _ => return Err(Failure::Location),
        }
    }
    Ok(())
}
