// SPDX-License-Identifier: MIT
// Read-only client for the notification-area worker. No SQLite, launcher,
// UI runtime, script host, writable files, or access to document data.
#pragma once
#include "pipe.h"
#include "private-files.h"
#include <bcrypt.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>
#include <array>
#include <cmath>
#include <optional>
#include <set>
#include <string_view>

namespace ivoraige::observer {
using pipe::Handle;
using pipe::require;
using winrt::Windows::Data::Json::JsonObject;
using winrt::Windows::Data::Json::JsonValueType;
namespace files = win::private_files;

struct Apartment {
  Apartment() { winrt::init_apartment(winrt::apartment_type::multi_threaded); }
  ~Apartment() {
    // This executable runs one refresh at a time on short-lived workers.
    // Release cached JsonObject factories before the last MTA thread exits.
    // A later refresh can otherwise reuse a factory from a retired apartment.
    winrt::clear_factory_cache();
    winrt::uninit_apartment();
  }
};

inline std::wstring environment(const wchar_t* key) {
  const auto size = GetEnvironmentVariableW(key, nullptr, 0);
  if (!size) {
    require(GetLastError() == ERROR_ENVVAR_NOT_FOUND || GetLastError() == ERROR_SUCCESS);
    return {};
  }
  std::wstring value(size, 0);
  require(GetEnvironmentVariableW(key, value.data(), size) == size - 1);
  value.pop_back();
  return value;
}

inline std::wstring directory() {
  auto root = environment(L"IVORAIGE_HOST_REGISTRY_ROOT");
  if (root.empty()) root = environment(L"LOCALAPPDATA");
  const files::Path path(root, true);
  require(path.rootLength == 7);
  return path.name + (path.name.back() == L'\\' ? L"" : L"\\") + L"ivoraige-host";
}

inline std::string hex(const BYTE* bytes, size_t length) {
  constexpr char digits[] = "0123456789abcdef";
  std::string value;
  for (size_t i = 0; i < length; ++i) {
    value += digits[bytes[i] >> 4];
    value += digits[bytes[i] & 15];
  }
  return value;
}

inline std::wstring hashed(const std::string& value, bool full = false) {
  BYTE digest[32]{};
  require(BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0,
                     reinterpret_cast<PUCHAR>(const_cast<char*>(value.data())),
                     static_cast<ULONG>(value.size()), digest, sizeof(digest)) == 0);
  const auto name = hex(digest, full ? sizeof(digest) : 12);
  return {name.begin(), name.end()};
}

inline std::string requestId() {
  BYTE bytes[16];
  require(BCryptGenRandom(nullptr, bytes, sizeof(bytes), BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0);
  return hex(bytes, sizeof(bytes));
}

inline bool uuid(const std::string& value) {
  if (value.size() != 36) return false;
  for (size_t index = 0; index < value.size(); ++index) {
    const char c = value[index];
    const bool separator = index == 8 || index == 13 || index == 18 || index == 23;
    if (separator ? c != '-' : !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') ||
                                 (c >= 'A' && c <= 'F'))) return false;
  }
  return true;
}

inline std::string id(const JsonObject& object, const wchar_t* key) {
  const auto value = winrt::to_string(object.GetNamedString(key));
  require(uuid(value));
  return value;
}

// Check the actual file handle before reading. An inaccessible, oversize,
// malformed or redirected publication is unverifiable, never "absent".
inline std::optional<std::string> readPrivate(const std::wstring& path, DWORD limit) {
  Handle h(CreateFileW(path.c_str(), GENERIC_READ | READ_CONTROL, files::shareAll, nullptr,
                       OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  if (h.get() == INVALID_HANDLE_VALUE) {
    const DWORD error = GetLastError();
    if (error == ERROR_FILE_NOT_FOUND) return {};
    pipe::fail(error);
  }
  files::assertPrivate(h.get(), false, files::processIdentity());
  BY_HANDLE_FILE_INFORMATION info{};
  require(GetFileType(h.get()) == FILE_TYPE_DISK && GetFileInformationByHandle(h.get(), &info) &&
          info.nNumberOfLinks == 1 && info.nFileSizeHigh == 0 && info.nFileSizeLow <= limit);
  std::string value(static_cast<size_t>(info.nFileSizeLow) + 1, 0);
  DWORD bytes{};
  require(ReadFile(h.get(), value.data(), info.nFileSizeLow + 1, &bytes, nullptr) && bytes == info.nFileSizeLow);
  value.resize(bytes);
  return value;
}

struct Store {
  Handle handle;
  std::wstring path;
  std::string dev, ino, birthtimeNs;
  bool caseSensitive = false;
};

// A missing target may still be protected by an earlier spelling. Only an
// exact canonical spelling can authenticate a live registration.
inline bool selectsPath(const Store& store, const std::wstring& recorded) {
  if (store.path == recorded) return true;
  if (store.handle || store.caseSensitive || store.path.size() != recorded.size()) return false;
  const auto length = static_cast<int>(recorded.size());
  return CompareStringOrdinal(store.path.data(), length, recorded.data(), length, TRUE) == CSTR_EQUAL;
}

// No data read permission. Resolve links through the handle and pin that
// identity until the authenticated response and publication recheck finish.
inline Store storeAt(const std::wstring& dataDir) {
  const files::Path folder(dataDir, true);
  require(folder.rootLength == 7 && GetDriveTypeW(folder.name.substr(0, 7).c_str()) != DRIVE_REMOTE);
  const auto path = folder.name + (folder.name.back() == L'\\' ? L"" : L"\\") + L"store.sqlite";
  Handle h(CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES, files::shareAll, nullptr, OPEN_EXISTING, 0, nullptr));
  if (h.get() == INVALID_HANDLE_VALUE) {
    const DWORD error = GetLastError();
    if (error == ERROR_PATH_NOT_FOUND) {
      // A pending journal may still name this absolute path after its parent was moved.
      Store missing;
      missing.path = path.substr(4);
      return missing;
    }
    if (error != ERROR_FILE_NOT_FOUND) pipe::fail(error);
    Handle parent(CreateFileW(folder.name.c_str(), FILE_READ_ATTRIBUTES, files::shareAll, nullptr, OPEN_EXISTING,
                              FILE_FLAG_BACKUP_SEMANTICS, nullptr));
    require(parent.get() != INVALID_HANDLE_VALUE);
    std::wstring canonical(32768, 0);
    const DWORD size = GetFinalPathNameByHandleW(parent.get(), canonical.data(), static_cast<DWORD>(canonical.size()), 0);
    require(size > 4 && size < canonical.size());
    canonical.resize(size);
    Store missing;
    FILE_CASE_SENSITIVE_INFO sensitivity{};
    if (GetFileInformationByHandleEx(parent.get(), FileCaseSensitiveInfo, &sensitivity, sizeof(sensitivity)))
      missing.caseSensitive = (sensitivity.Flags & FILE_CS_FLAG_CASE_SENSITIVE_DIR) != 0;
    missing.path = canonical.substr(4) + (canonical.back() == L'\\' ? L"" : L"\\") + L"store.sqlite";
    return missing;
  }
  BY_HANDLE_FILE_INFORMATION info{};
  require(GetFileType(h.get()) == FILE_TYPE_DISK && GetFileInformationByHandle(h.get(), &info) &&
          !(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && info.nNumberOfLinks == 1);
  std::wstring canonical(32768, 0);
  const DWORD length = GetFinalPathNameByHandleW(h.get(), canonical.data(), static_cast<DWORD>(canonical.size()), 0);
  require(length > 4 && length < canonical.size() && canonical.compare(0, 4, L"\\\\?\\") == 0);
  canonical.resize(length);
  const auto number = (static_cast<ULONGLONG>(info.nFileIndexHigh) << 32) | info.nFileIndexLow;
  const auto created = (static_cast<ULONGLONG>(info.ftCreationTime.dwHighDateTime) << 32) |
                       info.ftCreationTime.dwLowDateTime;
  require(number != 0);
  return {std::move(h), canonical.substr(4), std::to_string(info.dwVolumeSerialNumber),
          std::to_string(number), created > 116444736000000000ULL ?
          std::to_string(created - 116444736000000000ULL) + "00" : ""};
}

struct Registration {
  std::string domain, registration;
};

inline bool sha256(std::wstring_view value) {
  return value.size() == 64 && value.find_first_not_of(L"0123456789abcdef") == std::wstring_view::npos;
}

// Validate the same registry fields even on a path with no live owner.
inline std::wstring checkedPath(const JsonObject& record, bool allowMissing = false) {
  id(record, L"domainId");
  id(record, L"registrationId");
  require(record.GetNamedString(L"status") == L"completed" && sha256(record.GetNamedString(L"ownerConfigBinding")));
  if (record.HasKey(L"ownerConfigFields"))
    for (const auto& field : record.GetNamedObject(L"ownerConfigFields")) require(sha256(field.Value().GetString()));
  const auto file = record.GetNamedValue(L"fileIdentity");
  if (!allowMissing || file.ValueType() != JsonValueType::Null) {
    const auto identity = file.GetObject();
    require(identity.GetNamedString(L"platform") == L"win32" &&
            identity.GetNamedValue(L"ino").ValueType() == JsonValueType::String &&
            identity.GetNamedValue(L"dev").ValueType() == JsonValueType::String);
    if (identity.HasKey(L"birthtimeNs")) {
      const std::wstring birth(identity.GetNamedString(L"birthtimeNs"));
      require(!birth.empty() && birth.find_first_not_of(L"0123456789") == std::wstring::npos);
    }
  }
  return std::wstring(record.GetNamedString(L"canonicalStore"));
}

inline Registration findStore(const std::string& bytes, const Store& store) {
  const auto registry = JsonObject::Parse(winrt::to_hstring(bytes));
  require(registry.GetNamedNumber(L"schemaVersion") == 1);
  Registration selected;
  std::set<std::wstring> paths;
  std::set<std::string> domains;
  for (const auto& item : registry.GetNamedArray(L"domains")) {
    const auto record = item.GetObject();
    const auto path = checkedPath(record);
    const auto domain = winrt::to_string(record.GetNamedString(L"domainId"));
    require(paths.insert(path).second && domains.insert(domain).second);
    if (!selectsPath(store, path)) continue;
    const auto registration = winrt::to_string(record.GetNamedString(L"registrationId"));
    const auto identity = record.GetNamedObject(L"fileIdentity");
    require(store.handle != nullptr);
    require(winrt::to_string(identity.GetNamedString(L"dev")) == store.dev &&
            winrt::to_string(identity.GetNamedString(L"ino")) == store.ino);
    if (identity.HasKey(L"birthtimeNs"))
      require(winrt::to_string(identity.GetNamedString(L"birthtimeNs")) == store.birthtimeNs);
    selected = {domain, registration};
  }
  return selected;
}

struct Deadline {
  HANDLE cancelled;
  ULONGLONG until = GetTickCount64() + 4000;
  DWORD remaining() const {
    const auto now = GetTickCount64();
    if (now >= until || (cancelled && WaitForSingleObject(cancelled, 0) != WAIT_TIMEOUT))
      pipe::fail(ERROR_CANCELLED);
    return static_cast<DWORD>(until - now);
  }
};

// No endpoint can authenticate an absent or temporary result. Check only
// published journals here, including a migration whose *source* is this
// store. Never infer safety from a missing publication or repair any files.
inline void checkIntent(const JsonObject& value, const Store& store, bool global) {
  const auto version = value.GetNamedNumber(L"version");
  if (global && version == 3 && value.Size() == 2 && value.GetNamedString(L"layout") == L"per-store") return;
  require(version == 1 || version == 2 || version == 3);
  id(value, L"transactionId");
  const auto mode = value.GetNamedString(L"mode");
  require(mode == L"initialize" || mode == L"migrate" || mode == L"copy" || mode == L"adopt-copy" ||
          mode == L"refresh-identity" || mode == L"repair-registration");
  require(!selectsPath(store, checkedPath(value.GetNamedObject(L"record"), version < 3)));
  const auto source = value.GetNamedValue(L"source");
  if (source.ValueType() != JsonValueType::Null) {
    const auto origin = checkedPath(source.GetObject());
    require(mode != L"migrate" || !selectsPath(store, origin));
  }
  if (version == 1) require(sha256(value.GetNamedString(L"beforeRevision")));
  else {
    const auto prior = value.GetNamedValue(L"targetBefore");
    if (prior.ValueType() != JsonValueType::Null) checkedPath(prior.GetObject());
  }
  if (mode == L"adopt-copy") {
    require(version == 3 && source.ValueType() == JsonValueType::Null &&
            value.GetNamedValue(L"targetBefore").ValueType() == JsonValueType::Null);
    const auto metadata = value.GetNamedObject(L"metadataBefore");
    require(metadata.Size() == 3 && metadata.GetNamedNumber(L"bindingVersion") == 1);
    id(metadata, L"domainId");
    id(metadata, L"registrationId");
  }
  if (version == 3) {
    const auto phase = value.GetNamedString(L"phase");
    require(phase == L"writing" || (phase == L"prepared" && mode == L"initialize"));
  }
}

inline void checkIntents(const std::wstring& dir, const Store& store, const Deadline& deadline) {
  WIN32_FIND_DATAW entry{};
  const auto handle = FindFirstFileW((dir + L"\\domain-intent*.json").c_str(), &entry);
  if (handle == INVALID_HANDLE_VALUE) {
    const auto error = GetLastError();
    if (error == ERROR_FILE_NOT_FOUND) return;
    pipe::fail(error);
  }
  struct Search { HANDLE value; ~Search() { FindClose(value); } } search{handle};
  const auto target = L"domain-intent-" + hashed(winrt::to_string(store.path), true) + L".json";
  size_t scanned = 0;
  do {
    deadline.remaining();
    require(++scanned <= 128);
    const std::wstring name(entry.cFileName);
    const bool global = name == L"domain-intent.json";
    constexpr std::wstring_view prefix = L"domain-intent-";
    if (!global && (!name.starts_with(prefix) || !name.ends_with(L".json") ||
        name.size() != prefix.size() + 64 + 5 || !sha256(name.substr(prefix.size(), 64)))) continue;
    const auto raw = readPrivate(dir + L"\\" + name, 64 * 1024);
    if (!raw) continue;
    require(name != target);
    checkIntent(JsonObject::Parse(winrt::to_hstring(*raw)), store, global);
  } while (FindNextFileW(handle, &entry));
  require(GetLastError() == ERROR_NO_MORE_FILES);
}

inline DWORD transfer(HANDLE channel, void* buffer, DWORD length, bool write, const Deadline& deadline) {
  const DWORD left = deadline.remaining();
  Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  require(event != nullptr);
  OVERLAPPED pending{};
  pending.hEvent = event.get();
  DWORD transferred{};
  const BOOL ready = write ? WriteFile(channel, buffer, length, &transferred, &pending) :
                             ReadFile(channel, buffer, length, &transferred, &pending);
  if (!ready) {
    const DWORD code = GetLastError();
    if (code != ERROR_IO_PENDING) pipe::fail(code);
    HANDLE events[] = {event.get(), deadline.cancelled};
    if (WaitForMultipleObjects(deadline.cancelled ? 2 : 1, events, FALSE, left) != WAIT_OBJECT_0) {
      // Cancellation is a request. Keep the event, OVERLAPPED, buffer and
      // channel alive until the kernel has actually completed the operation.
      CancelIoEx(channel, &pending);
      GetOverlappedResult(channel, &pending, &transferred, TRUE);
      pipe::fail(ERROR_CANCELLED);
    }
    if (!GetOverlappedResult(channel, &pending, &transferred, TRUE)) pipe::fail();
  }
  require(transferred > 0 && transferred <= length);
  return transferred;
}

inline Handle connect(const std::wstring& address, DWORD& pid, const Deadline& deadline) {
  for (;;) {
    deadline.remaining();
    try { return pipe::connect(address, pid); }
    catch (const std::system_error& failure) {
      if (failure.code().value() != ERROR_PIPE_BUSY) throw;
      Sleep((std::min)(deadline.remaining(), 10UL));
    }
  }
}

inline std::string exchange(HANDLE channel, std::string& request, const Deadline& deadline) {
  require(transfer(channel, request.data(), static_cast<DWORD>(request.size()), true, deadline) == request.size());
  std::array<char, 4096> frame;
  DWORD used = 0;
  while (used < frame.size()) {
    const DWORD count = transfer(channel, frame.data() + used, static_cast<DWORD>(frame.size()) - used, false, deadline);
    used += count;
    const auto newline = std::find(frame.begin(), frame.begin() + used, '\n');
    if (newline != frame.begin() + used) {
      require(newline + 1 == frame.begin() + used);
      return std::string(frame.data(), used - 1);
    }
  }
  pipe::fail(ERROR_INVALID_DATA);
}

inline int count(const JsonObject& object, const wchar_t* key) {
  const auto field = object.GetNamedValue(key);
  if (field.ValueType() == JsonValueType::Null) return -1;
  const double number = field.GetNumber();
  require(number >= 0 && number <= 2147483647.0 && std::floor(number) == number);
  return static_cast<int>(number);
}

inline std::string project(const std::string& bytes, const Registration& selected,
                           const std::string& generation, const std::string& nonce, DWORD pid) {
  const auto frame = JsonObject::Parse(winrt::to_hstring(bytes));
  require(frame.Size() == 2 && frame.GetNamedBoolean(L"ok"));
  const auto result = frame.GetNamedObject(L"result");
  require(result.Size() == 11 && id(result, L"generation") == generation &&
          id(result, L"registrationId") == selected.registration && id(result, L"dataDomainRef") == selected.domain &&
          winrt::to_string(result.GetNamedString(L"requestId")) == nonce &&
          result.GetNamedString(L"lifetime") == L"resident" && result.GetNamedString(L"storeOwnership") == L"held" &&
          pid > 0 && count(result, L"ownerPid") == static_cast<int>(pid));
  const auto status = winrt::to_string(result.GetNamedString(L"status"));
  const auto service = result.GetNamedValue(L"mcp");
  const int running = count(result, L"running"), queued = count(result, L"queued");
  if (status != "ready") {
    require((status == "starting" || status == "draining" || status == "stopping" || status == "failed") &&
            running == -1 && queued == -1 && service.ValueType() == JsonValueType::Null);
    return status + " " + generation;
  }
  int flag = -1;
  if (service.ValueType() != JsonValueType::Null) {
    const auto mcp = service.GetObject();
    require(mcp.Size() == 3);
    const bool available = mcp.GetNamedBoolean(L"available"), busy = mcp.GetNamedBoolean(L"busy");
    const bool enabled = mcp.GetNamedBoolean(L"enabled");
    flag = !available ? -2 : busy ? -3 : enabled ? 1 : 0;
  }
  // This narrow line is also understood by the shell menu. Only authenticated
  // numeric facts and the generation leave the worker, never file or JSON text.
  return "ready " + generation + " " + std::to_string(flag) + " " + std::to_string(running) +
         " " + std::to_string(queued) + " " + std::to_string(pid);
}

using Process = std::shared_ptr<void>;

// Only the tray that authenticated this exact publication can witness its
// owner's death. A missing pipe, timeout or PID alone proves nothing.
struct Witness {
  Process process;
  std::string registration, publication;
};

inline std::string query(const std::wstring& dataDir, const Deadline& deadline, Witness& observed,
                         const Witness* previous) {
  const auto dir = directory();
  const auto store = storeAt(dataDir);
  try { win::privateFileOperation("assertDirectory", dir); }
  catch (const std::system_error& e) {
    if (files::missing(e.code().value())) return "absent";
    throw;
  }
  constexpr DWORD registryLimit = 8 * 1024 * 1024;
  const auto registryFile = dir + L"\\domains.json";
  const auto registry = readPrivate(registryFile, registryLimit);
  Apartment apartment;
  const auto unpublished = [&](const char* status) {
    checkIntents(dir, store, deadline);
    return std::string(status);
  };
  if (!registry) return unpublished("absent");
  const auto selected = findStore(*registry, store);
  if (selected.domain.empty()) return unpublished("absent");
  const auto prefix = dir + L"\\host-" + hashed(selected.domain);
  const auto publication = readPrivate(prefix + L".json", 4096);
  if (!publication) return unpublished("absent");
  const auto record = JsonObject::Parse(winrt::to_hstring(*publication));
  const bool installed = record.HasKey(L"installId");
  require(record.Size() == (installed ? 6u : 5u) && id(record, L"dataDomainRef") == selected.domain);
  if (installed) id(record, L"installId");
  const auto generation = id(record, L"generation");
  if (record.GetNamedString(L"lifetime") == L"ephemeral") {
    require(record.GetNamedString(L"kind") == L"in-process" &&
            record.GetNamedValue(L"address").ValueType() == JsonValueType::Null);
    return unpublished("temporary");
  }
  require(record.GetNamedString(L"kind") == L"pipe-capability" && record.GetNamedString(L"lifetime") == L"resident");
  const std::wstring address(record.GetNamedString(L"address"));
  pipe::validate(address);
  auto secret = readPrivate(prefix + L"-" + hashed(generation) + L".cap", 128).value();
  if (!secret.empty() && secret.back() == '\n') secret.pop_back();
  require(secret.size() == 43 && secret.find_first_not_of(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") == std::string::npos);
  const auto confirm = [&] {
    // A delayed reply from a retired generation must not replace a newer one.
    win::privateFileOperation("assertDirectory", dir);
    require(readPrivate(prefix + L".json", 4096) == publication);
    const auto next = storeAt(dataDir);
    require(next.path == store.path && next.dev == store.dev && next.ino == store.ino &&
            next.birthtimeNs == store.birthtimeNs);
    const auto current = readPrivate(registryFile, registryLimit).value();
    if (current != *registry) {
      const auto binding = findStore(current, next);
      require(binding.domain == selected.domain && binding.registration == selected.registration);
    }
  };
  DWORD pid{};
  Handle channel;
  try { channel = connect(address, pid, deadline); }
  catch (const std::system_error& e) {
    if (e.code().value() != ERROR_FILE_NOT_FOUND || !previous || !previous->process ||
        previous->registration != selected.registration || previous->publication != *publication ||
        WaitForSingleObject(previous->process.get(), 0) != WAIT_OBJECT_0) throw;
    checkIntents(dir, store, deadline);
    confirm();
    return "retired " + generation;
  }
  // Pin the same-user process before sending the challenge. A PID alone
  // could be reused after the response. This handle grants no control.
  Process process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid), pipe::Close{});
  require(process && pipe::processSid(process.get()) == pipe::currentSid());
  const auto nonce = requestId();
  // Every interpolated value is restricted above to hex, UUID or base64url.
  auto request = "{\"interfaceVersion\":\"HostControl@1\",\"minor\":0,\"action\":\"summary\",\"requestId\":\"" +
    nonce + "\",\"expectedGeneration\":\"" + generation + "\",\"params\":{\"dataDomainRef\":\"" + selected.domain +
    "\",\"registrationId\":\"" + selected.registration + "\"},\"capability\":\"" + secret + "\"}\n";
  const auto response = exchange(channel.get(), request, deadline);
  const auto output = project(response, selected, generation, nonce, pid);
  confirm();
  require(WaitForSingleObject(process.get(), 0) == WAIT_TIMEOUT);
  observed = {std::move(process), selected.registration, *publication};
  return output;
}

inline std::string observe(const std::wstring& dataDir, HANDLE cancelled = nullptr,
                           Witness* observed = nullptr, const Witness* previous = nullptr) noexcept {
  try {
    Deadline deadline{cancelled};
    Witness pin;
    auto status = query(dataDir, deadline, pin, previous);
    deadline.remaining();
    if (observed) *observed = std::move(pin);
    return status;
  } catch (...) { return "unknown"; }
}
} // namespace ivoraige::observer
