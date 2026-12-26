// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors; see LICENSE for the full notice.
#pragma once

#include <windows.h>
#include <aclapi.h>
#include <sddl.h>

#include <algorithm>
#include <cstddef>
#include <memory>
#include <string>
#include <string_view>
#include <system_error>

namespace ivoraige::win {
namespace private_files {

[[noreturn]] inline void fail(DWORD code, const char* operation) {
  throw std::system_error(static_cast<int>(code), std::system_category(), operation);
}

inline void check(BOOL result, const char* operation) {
  if (!result) fail(GetLastError(), operation);
}

inline void requirePrivate(bool condition, const char* reason) {
  if (!condition) fail(ERROR_ACCESS_DENIED, reason);
}

struct CloseHandleDeleter {
  void operator()(HANDLE handle) const noexcept { CloseHandle(handle); }
};

struct LocalFreeDeleter {
  void operator()(HLOCAL memory) const noexcept { LocalFree(memory); }
};

using Handle = std::unique_ptr<void, CloseHandleDeleter>;
using LocalMemory = std::unique_ptr<void, LocalFreeDeleter>;

inline LocalMemory knownSid(const wchar_t* text) {
  PSID sid = nullptr;
  check(ConvertStringSidToSidW(text, &sid), "ConvertStringSidToSidW");
  return LocalMemory(sid);
}

class Identity {
 public:
  Identity() {
    HANDLE token = nullptr;
    check(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token), "OpenProcessToken");
    const Handle processToken(token);
    alignas(TOKEN_USER) BYTE data[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    DWORD used = 0;
    check(GetTokenInformation(processToken.get(), TokenUser, data, sizeof(data), &used),
          "GetTokenInformation(TokenUser)");
    const auto user = reinterpret_cast<const TOKEN_USER*>(data)->User.Sid;
    requirePrivate(IsValidSid(user) != FALSE, "Invalid process user SID");
    check(CopySid(sizeof(owner_), owner_, user), "CopySid");
  }

  PSID owner() const { return const_cast<BYTE*>(owner_); }
  bool isOwner(PSID sid) const { return EqualSid(sid, owner()) != FALSE; }
  bool isSystem(PSID sid) const { return EqualSid(sid, system_.get()) != FALSE; }

  bool trustedAncestor(PSID sid) const {
    return isOwner(sid) || isSystem(sid) || EqualSid(sid, administrators_.get()) ||
           EqualSid(sid, trustedInstaller_.get());
  }

  bool trustedAncestorAce(PSID sid) const {
    return trustedAncestor(sid) || EqualSid(sid, creatorOwner_.get()) ||
           EqualSid(sid, ownerRights_.get());
  }

 private:
  alignas(DWORD) BYTE owner_[SECURITY_MAX_SID_SIZE]{};
  const LocalMemory system_ = knownSid(L"S-1-5-18");
  const LocalMemory administrators_ = knownSid(L"S-1-5-32-544");
  // Windows volume roots may be owned by this exact servicing principal.
  const LocalMemory trustedInstaller_ =
      knownSid(L"S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");
  const LocalMemory creatorOwner_ = knownSid(L"S-1-3-0");
  const LocalMemory ownerRights_ = knownSid(L"S-1-3-4");
};

inline const Identity& processIdentity() {
  // The filesystem calls must use the same identity as the SID checks.
  HANDLE token = nullptr;
  if (OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &token)) {
    const Handle impersonation(token);
    fail(ERROR_ACCESS_DENIED, "Private file operation on an impersonating thread");
  }
  const DWORD code = GetLastError();
  if (code == ERROR_CANT_OPEN_ANONYMOUS)
    fail(ERROR_ACCESS_DENIED, "Private file operation on an anonymous thread");
  if (code != ERROR_NO_TOKEN) fail(code, "OpenThreadToken");
  static const Identity identity;
  return identity;
}

inline bool equalPathPart(std::wstring_view value, std::wstring_view expected) {
  return value.size() == expected.size() &&
         CompareStringOrdinal(value.data(), static_cast<int>(value.size()),
                              expected.data(), static_cast<int>(expected.size()), TRUE) == CSTR_EQUAL;
}

inline bool isDosDevice(std::wstring_view component) {
  auto stem = component.substr(0, component.find(L'.'));
  while (!stem.empty() && stem.back() == L' ') stem.remove_suffix(1);
  if (equalPathPart(stem, L"CON") || equalPathPart(stem, L"PRN") || equalPathPart(stem, L"AUX") ||
      equalPathPart(stem, L"NUL") || equalPathPart(stem, L"CONIN$") || equalPathPart(stem, L"CONOUT$"))
    return true;
  return stem.size() == 4 && std::wstring_view(L"123456789\u00b9\u00b2\u00b3").find(stem.back()) !=
                                std::wstring_view::npos &&
         (equalPathPart(stem.substr(0, 3), L"COM") || equalPathPart(stem.substr(0, 3), L"LPT"));
}

inline void validateComponent(std::wstring_view component, bool filesystemEntry) {
  if (component.empty() || component.back() == L'.' || component.back() == L' ' ||
      component.find_first_of(L"<>:\"|?*") != std::wstring_view::npos ||
      std::any_of(component.begin(), component.end(), [](wchar_t ch) { return ch < L' '; }) ||
      (filesystemEntry && isDosDevice(component))) {
    fail(ERROR_INVALID_NAME, "Invalid private filesystem path component");
  }
}

class Path {
 public:
  explicit Path(const std::wstring& path, bool directory) : name(path) {
    if (name.size() >= 32767) fail(ERROR_FILENAME_EXCED_RANGE, "Private filesystem path");
    std::replace(name.begin(), name.end(), L'/', L'\\');
    const bool extended = name.compare(0, 4, L"\\\\?\\") == 0;
    const std::size_t start = extended ? 4 : 0;
    const bool drive = name.size() >= start + 3 && name[start + 1] == L':' && name[start + 2] == L'\\' &&
                       ((name[start] >= L'A' && name[start] <= L'Z') ||
                        (name[start] >= L'a' && name[start] <= L'z'));
    if (drive) {
      if (!extended) name.insert(0, L"\\\\?\\");
      rootLength = 7;
    } else {
      if (!extended && name.compare(0, 2, L"\\\\") == 0) name.replace(0, 2, L"\\\\?\\UNC\\");
      if (!equalPathPart(std::wstring_view(name).substr(0, 8), L"\\\\?\\UNC\\"))
        fail(ERROR_INVALID_NAME, "Expected an absolute drive or UNC path");
      const auto serverEnd = name.find(L'\\', 8);
      if (serverEnd == std::wstring::npos) fail(ERROR_INVALID_NAME, "Missing UNC share");
      validateComponent(std::wstring_view(name).substr(8, serverEnd - 8), false);
      const auto shareEnd = name.find(L'\\', serverEnd + 1);
      validateComponent(std::wstring_view(name).substr(serverEnd + 1, shareEnd - serverEnd - 1), false);
      if (shareEnd == std::wstring::npos) name += L'\\';
      rootLength = shareEnd == std::wstring::npos ? name.size() : shareEnd + 1;
    }
    if (!directory && name.back() == L'\\')
      fail(ERROR_INVALID_NAME, "Private file path must name a file");
    while (name.size() > rootLength && name.back() == L'\\') name.pop_back();
    if (name.size() >= 32767) fail(ERROR_FILENAME_EXCED_RANGE, "Private filesystem path");
    // A literal extended path prevents Win32 from silently changing which
    // components are inspected. Reject ambiguous Win32 names and streams.
    for (auto startPart = rootLength; startPart < name.size();) {
      const auto endPart = name.find(L'\\', startPart);
      validateComponent(std::wstring_view(name).substr(startPart, endPart - startPart), true);
      if (endPart == std::wstring::npos) break;
      startPart = endPart + 1;
    }
  }

  std::wstring name;
  std::size_t rootLength = 0;
};

constexpr DWORD shareAll = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
constexpr DWORD noFollow = FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS;

inline Handle openEntry(const std::wstring& path) {
  const HANDLE handle = CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES | READ_CONTROL, shareAll, nullptr,
                                    OPEN_EXISTING, noFollow, nullptr);
  if (handle == INVALID_HANDLE_VALUE) fail(GetLastError(), "Open private filesystem entry");
  return Handle(handle);
}

inline void checkType(HANDLE handle, bool directory) {
  FILE_ATTRIBUTE_TAG_INFO information{};
  check(GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &information, sizeof(information)),
        "Read private filesystem entry attributes");
  requirePrivate((information.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) == 0,
                 "Private filesystem entry is a reparse point");
  requirePrivate(((information.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) == directory,
                 "Unexpected private filesystem entry type");
}

class Access {
 public:
  explicit Access(HANDLE handle) {
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    const DWORD code = GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                                       &owner, nullptr, &acl, nullptr, &descriptor);
    descriptor_.reset(descriptor);
    if (code != ERROR_SUCCESS) fail(code, "Read private filesystem ACL");
    requirePrivate(owner && IsValidSid(owner), "Private filesystem entry has no valid owner");
    requirePrivate(acl && IsValidAcl(acl), "Private filesystem entry has no valid DACL");
  }

  bool isProtected() const {
    SECURITY_DESCRIPTOR_CONTROL control = 0;
    DWORD revision = 0;
    check(GetSecurityDescriptorControl(descriptor_.get(), &control, &revision),
          "Read private filesystem ACL control");
    return (control & SE_DACL_PROTECTED) != 0;
  }

  const ACE_HEADER* entry(DWORD index) const {
    void* raw = nullptr;
    check(GetAce(acl, index, &raw), "Read private filesystem ACE");
    return static_cast<const ACE_HEADER*>(raw);
  }

  PSID owner = nullptr;
  PACL acl = nullptr;

 private:
  LocalMemory descriptor_;
};

inline PSID allowSid(const ACE_HEADER* header) {
  // The caller has checked the type. Bound the variable-length SID by the ACE
  // before passing it to the Win32 SID routines.
  constexpr std::size_t offset = offsetof(ACCESS_ALLOWED_ACE, SidStart);
  requirePrivate(header->AceSize >= offset + offsetof(SID, SubAuthority),
                 "Truncated private filesystem ACE");
  auto sid = const_cast<BYTE*>(reinterpret_cast<const BYTE*>(header)) + offset;
  const auto* structure = reinterpret_cast<const SID*>(sid);
  requirePrivate(structure->SubAuthorityCount <= SID_MAX_SUB_AUTHORITIES &&
                     GetSidLengthRequired(structure->SubAuthorityCount) <= header->AceSize - offset &&
                     IsValidSid(sid),
                 "Invalid private filesystem ACE SID");
  return sid;
}

inline ACCESS_MASK allowRights(const ACE_HEADER* header) {
  ACCESS_MASK rights = reinterpret_cast<const ACCESS_ALLOWED_ACE*>(header)->Mask;
  GENERIC_MAPPING mapping{FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_GENERIC_EXECUTE, FILE_ALL_ACCESS};
  MapGenericMask(&rights, &mapping);
  return rights;
}

inline void assertPrivate(HANDLE handle, bool directory, const Identity& identity) {
  checkType(handle, directory);
  const Access access(handle);
  requirePrivate(access.isProtected(), "Private filesystem entry has an inheriting DACL");
  requirePrivate(identity.isOwner(access.owner), "Private filesystem entry has the wrong owner");
  bool ownerCanRead = false;
  for (DWORD i = 0; i < access.acl->AceCount; ++i) {
    const auto* entry = access.entry(i);
    requirePrivate(entry->AceType == ACCESS_ALLOWED_ACE_TYPE && (entry->AceFlags & INHERITED_ACE) == 0,
                   "Unexpected private filesystem ACE");
    const PSID sid = allowSid(entry);
    const bool owner = identity.isOwner(sid);
    requirePrivate(owner || identity.isSystem(sid), "Foreign private filesystem ACE");
    if (owner && (entry->AceFlags & INHERIT_ONLY_ACE) == 0 && (allowRights(entry) & FILE_READ_DATA) != 0)
      ownerCanRead = true;
  }
  requirePrivate(ownerCanRead, "Private filesystem owner has no read access");
}

// A volume has no parent directory in which DELETE could replace it. Verify
// the actual handle only for this exception: a SUBST drive can name a folder.
inline bool safeAncestorAccess(HANDLE handle, bool driveRoot, ACCESS_MASK blocked) {
  if (!blocked) return true;
  if (blocked != DELETE || !driveRoot) return false;
  constexpr wchar_t root[] = L"\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\";
  wchar_t buffer[_countof(root)]{};
  const auto count = GetFinalPathNameByHandleW(handle, buffer, _countof(buffer), VOLUME_NAME_GUID);
  if (count != _countof(root) - 1) return false;
  const std::wstring_view path(buffer, count);
  constexpr std::wstring_view prefix = L"\\\\?\\Volume{";
  return path.substr(0, prefix.size()) == prefix && path.substr(count - 2) == L"}\\";
}

inline void assertAncestor(HANDLE handle, const Identity& identity, bool immediate, bool driveRoot) {
  checkType(handle, true);
  const Access access(handle);
  requirePrivate(identity.trustedAncestor(access.owner), "Untrusted private filesystem ancestor owner");
  // Create-only access in a higher ancestor (such as a volume root) does
  // not grant permission to replace the existing branch.
  constexpr ACCESS_MASK replace = FILE_DELETE_CHILD | DELETE | WRITE_DAC | WRITE_OWNER;
  const ACCESS_MASK forbidden = immediate ? replace | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY : replace;
  for (DWORD i = 0; i < access.acl->AceCount; ++i) {
    const auto* entry = access.entry(i);
    if ((entry->AceFlags & INHERIT_ONLY_ACE) != 0 || entry->AceType == ACCESS_DENIED_ACE_TYPE ||
        entry->AceType == ACCESS_DENIED_OBJECT_ACE_TYPE || entry->AceType == ACCESS_DENIED_CALLBACK_ACE_TYPE ||
        entry->AceType == ACCESS_DENIED_CALLBACK_OBJECT_ACE_TYPE)
      continue;
    requirePrivate(entry->AceType == ACCESS_ALLOWED_ACE_TYPE || entry->AceType == ACCESS_ALLOWED_CALLBACK_ACE_TYPE,
                   "Unexpected private filesystem ancestor ACE");
    const PSID sid = allowSid(entry);
    requirePrivate(identity.trustedAncestorAce(sid) ||
                       safeAncestorAccess(handle, driveRoot, allowRights(entry) & forbidden),
                   "Replaceable private filesystem ancestor");
  }
}

inline void assertAncestors(const Path& path, const Identity& identity, bool privateParent = false) {
  if (path.name.size() == path.rootLength) {
    requirePrivate(!privateParent, "Private file requires a private parent directory");
    return;
  }
  // Check each named component before descending into it. OPEN_REPARSE_POINT
  // applies to the final component of each individual open.
  for (auto end = path.rootLength;;) {
    const auto next = path.name.find(L'\\', end == path.rootLength ? end : end + 1);
    const auto directory = openEntry(path.name.substr(0, end));
    const bool immediate = next == std::wstring::npos;
    if (immediate && privateParent) assertPrivate(directory.get(), true, identity);
    else assertAncestor(directory.get(), identity, immediate, end == path.rootLength && path.name[5] == L':');
    if (immediate) return;
    end = next;
  }
}

class CreationSecurity {
 public:
  CreationSecurity(const Identity& identity, bool directory) {
    const DWORD inherit = directory ? CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE : 0;
    check(InitializeAcl(reinterpret_cast<PACL>(acl_), sizeof(acl_), ACL_REVISION), "Initialize private DACL");
    check(AddAccessAllowedAceEx(reinterpret_cast<PACL>(acl_), ACL_REVISION, inherit, FILE_ALL_ACCESS,
                                 identity.owner()),
          "Set private owner ACE");
    check(InitializeSecurityDescriptor(&descriptor_, SECURITY_DESCRIPTOR_REVISION),
          "Initialize private security descriptor");
    check(SetSecurityDescriptorOwner(&descriptor_, identity.owner(), FALSE), "Set private owner");
    check(SetSecurityDescriptorDacl(&descriptor_, TRUE, reinterpret_cast<PACL>(acl_), FALSE), "Set private DACL");
    check(SetSecurityDescriptorControl(&descriptor_, SE_DACL_PROTECTED, SE_DACL_PROTECTED),
          "Protect private DACL");
  }

  SECURITY_ATTRIBUTES attributes{sizeof(SECURITY_ATTRIBUTES), &descriptor_, FALSE};

 private:
  SECURITY_DESCRIPTOR descriptor_{};
  alignas(DWORD) BYTE acl_[sizeof(ACL) + offsetof(ACCESS_ALLOWED_ACE, SidStart) + SECURITY_MAX_SID_SIZE]{};
};

inline bool missing(DWORD error) { return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND; }

// One bit per name in a local shell path. A missing suffix ordinarily
// inherits the last existing parent's policy. Never create a probe file.
inline std::string shellCaseFlags(const std::wstring& directory) {
  const Path path(directory, true);
  if (path.rootLength != 7 || GetDriveTypeW(path.name.substr(0, 7).c_str()) == DRIVE_REMOTE)
    fail(ERROR_INVALID_NAME, "Expected a local shell path");
  std::string flags;
  bool absent = false;
  char policy = '0';
  for (size_t part = path.rootLength; part < path.name.size();) {
    if (!absent) {
      const auto parent = path.name.substr(0, part == path.rootLength ? part : part - 1);
      const auto raw = CreateFileW(parent.c_str(), FILE_READ_ATTRIBUTES, shareAll, nullptr,
                                   OPEN_EXISTING, noFollow, nullptr);
      if (raw == INVALID_HANDLE_VALUE) {
        const DWORD error = GetLastError();
        if (!missing(error)) fail(error, "Open shell parent directory");
        absent = true;
      } else {
        const Handle handle(raw);
        FILE_CASE_SENSITIVE_INFO info{};
        if (!GetFileInformationByHandleEx(handle.get(), FileCaseSensitiveInfo, &info, sizeof(info))) {
          const DWORD error = GetLastError();
          if (error != ERROR_INVALID_PARAMETER && error != ERROR_NOT_SUPPORTED && error != ERROR_INVALID_FUNCTION)
            fail(error, "Query shell directory case sensitivity");
        }
        policy = (info.Flags & FILE_CS_FLAG_CASE_SENSITIVE_DIR) ? '1' : '0';
      }
    }
    flags += policy;
    const auto end = path.name.find(L'\\', part);
    if (end == std::wstring::npos) break;
    part = end + 1;
  }
  return flags;
}
inline bool exists(DWORD error) { return error == ERROR_FILE_EXISTS || error == ERROR_ALREADY_EXISTS; }

inline void checkExistingFileType(const std::wstring& path, bool allowMissing) {
  const DWORD attributes = GetFileAttributesW(path.c_str());
  if (attributes == INVALID_FILE_ATTRIBUTES) {
    const DWORD code = GetLastError();
    if (allowMissing && missing(code)) return;
    fail(code, "Read private filesystem destination attributes");
  }
  requirePrivate((attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) == 0,
                 "Unexpected private filesystem destination type");
}

}  // namespace private_files

inline void privateFileOperation(const std::string& op, const std::wstring& path, const std::wstring& target = L"") {
  using namespace private_files;
  const bool directory = op == "assertDirectory" || op == "createDirectory";
  if (!directory && op != "assertFile" && op != "createFile" && op != "moveReplace")
    fail(ERROR_INVALID_PARAMETER, "Invalid private filesystem operation");
  const Path source(path, directory);
  const auto& identity = processIdentity();
  if (op == "moveReplace") {
    const Path destination(target, false);
    assertAncestors(source, identity);
    const auto sourceParent = std::wstring_view(source.name).substr(0, source.name.rfind(L'\\'));
    const auto targetParent = std::wstring_view(destination.name).substr(0, destination.name.rfind(L'\\'));
    if (sourceParent != targetParent) assertAncestors(destination, identity);
    const auto file = openEntry(source.name);
    assertPrivate(file.get(), false, identity);
    checkExistingFileType(destination.name, true);
    check(MoveFileExW(source.name.c_str(), destination.name.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH),
          "Replace private file");
    return;
  }
  if (op == "createFile") {
    assertAncestors(source, identity, true);
    CreationSecurity security(identity, false);
    const HANDLE handle = CreateFileW(source.name.c_str(), FILE_ALL_ACCESS, 0, &security.attributes,
                                      CREATE_NEW, FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (handle == INVALID_HANDLE_VALUE) {
      const DWORD code = GetLastError();
      if (exists(code)) checkExistingFileType(source.name, false);
      fail(code, "Create private file");
    }
    const Handle file(handle);
    assertPrivate(file.get(), false, identity);
    return;
  }
  assertAncestors(source, identity);
  if (op == "createDirectory") {
    CreationSecurity security(identity, true);
    if (!CreateDirectoryW(source.name.c_str(), &security.attributes)) {
      const DWORD code = GetLastError();
      if (!exists(code)) fail(code, "Create private directory");
    }
  }
  const auto entry = openEntry(source.name);
  assertPrivate(entry.get(), directory, identity);
}

}  // namespace ivoraige::win
