// SPDX-License-Identifier: MIT
// Security boundary shared by the Node transport and the notification-area client.
#pragma once
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <algorithm>
#include <memory>
#include <string>
#include <system_error>
#include <vector>

namespace ivoraige::pipe {
struct Close {
  void operator()(HANDLE h) const { if (h != INVALID_HANDLE_VALUE) CloseHandle(h); }
};
using Handle = std::unique_ptr<void, Close>;
using Local = std::unique_ptr<void, decltype(&LocalFree)>;

[[noreturn]] inline void fail(DWORD code = GetLastError()) {
  throw std::system_error(static_cast<int>(code ? code : ERROR_ACCESS_DENIED), std::system_category());
}
inline void require(bool ok) { if (!ok) fail(ERROR_ACCESS_DENIED); }

inline std::wstring sidString(PSID sid) {
  LPWSTR value = nullptr;
  if (!sid || !ConvertSidToStringSidW(sid, &value)) fail();
  Local release(value, LocalFree);
  return value;
}

inline std::wstring tokenSid(HANDLE token) {
  DWORD size = 0;
  GetTokenInformation(token, TokenUser, nullptr, 0, &size);
  if (GetLastError() != ERROR_INSUFFICIENT_BUFFER) fail();
  std::vector<BYTE> bytes(size);
  if (!GetTokenInformation(token, TokenUser, bytes.data(), size, &size)) fail();
  return sidString(reinterpret_cast<TOKEN_USER*>(bytes.data())->User.Sid);
}

inline std::wstring processSid(HANDLE process) {
  HANDLE token;
  if (!OpenProcessToken(process, TOKEN_QUERY, &token)) fail();
  return tokenSid(Handle(token).get());
}

inline const std::wstring& currentSid() {
  static const auto value = processSid(GetCurrentProcess());
  return value;
}

inline void validate(const std::wstring& address) {
  constexpr wchar_t prefix[] = L"\\\\.\\pipe\\ivoraige-";
  constexpr size_t offset = sizeof(prefix) / sizeof(wchar_t) - 1;
  require(address.size() == offset + 22 && address.compare(0, offset, prefix) == 0 &&
    std::all_of(address.begin() + offset, address.end(), [](wchar_t c) {
      return (c >= L'a' && c <= L'z') || (c >= L'A' && c <= L'Z') ||
             (c >= L'0' && c <= L'9') || c == L'-' || c == L'_';
    }));
}

// Inspect the connected object itself. Checking a name before opening it
// cannot establish the security of the object returned by CreateFile.
inline void verify(HANDLE h) {
  PSECURITY_DESCRIPTOR raw = nullptr;
  PACL acl = nullptr;
  PSID owner = nullptr;
  DWORD status = GetSecurityInfo(h, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                                 &owner, nullptr, &acl, nullptr, &raw);
  if (status != ERROR_SUCCESS) fail(status);
  Local release(raw, LocalFree);
  SECURITY_DESCRIPTOR_CONTROL flags{};
  DWORD revision{};
  if (!GetSecurityDescriptorControl(raw, &flags, &revision)) fail();
  require((flags & SE_DACL_PROTECTED) && sidString(owner) == currentSid() && acl && acl->AceCount == 1);
  void* data = nullptr;
  if (!GetAce(acl, 0, &data)) fail();
  auto ace = static_cast<ACCESS_ALLOWED_ACE*>(data);
  require(ace->Header.AceType == ACCESS_ALLOWED_ACE_TYPE && !ace->Header.AceFlags &&
          ace->Mask == FILE_ALL_ACCESS && sidString(&ace->SidStart) == currentSid());
}

inline Handle listen(const std::wstring& address, bool first) {
  validate(address);
  const auto sddl = L"O:" + currentSid() + L"D:P(A;;FA;;;" + currentSid() + L")";
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &descriptor, nullptr)) fail();
  Local release(descriptor, LocalFree);
  SECURITY_ATTRIBUTES security{sizeof(security), descriptor, FALSE};
  Handle h(CreateNamedPipeW(address.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED |
    (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0), PIPE_TYPE_BYTE | PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_UNLIMITED_INSTANCES, 65536, 65536, 5000, &security));
  if (h.get() == INVALID_HANDLE_VALUE) fail();
  verify(h.get());
  return h;
}

inline Handle connect(const std::wstring& address, DWORD& serverPid) {
  validate(address);
  Handle h(CreateFileW(address.c_str(), GENERIC_READ | GENERIC_WRITE | READ_CONTROL, 0, nullptr,
    OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
  if (h.get() == INVALID_HANDLE_VALUE) fail();
  verify(h.get());
  if (!GetNamedPipeServerProcessId(h.get(), &serverPid)) fail();
  Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, serverPid));
  if (!process) fail();
  require(processSid(process.get()) == currentSid());
  return h;
}

// Call after reading the first byte. Never invoke JS or run a callback
// while the thread carries an identification token.
inline DWORD authenticateClient(HANDLE h) {
  if (!ImpersonateNamedPipeClient(h)) fail();
  HANDLE raw = nullptr;
  const BOOL opened = OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &raw);
  const DWORD error = GetLastError();
  if (!RevertToSelf()) std::terminate();
  if (!opened) fail(error);
  require(tokenSid(Handle(raw).get()) == currentSid());
  DWORD pid{};
  if (!GetNamedPipeClientProcessId(h, &pid)) fail();
  return pid;
}
} // namespace ivoraige::pipe
