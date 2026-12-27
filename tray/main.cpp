#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#pragma comment(lib, "Uuid.lib")
#include <strsafe.h>
#include "../native/windows/observer.h"
#include <sstream>
#include <windowsx.h>
#include "icon.h"

#include <chrono>
#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <type_traits>
#include <utility>
#include <vector>

// A stable name keeps MSVC template symbols independent of the checkout path.
namespace ivoraige::tray {
constexpr UINT trayMessage = WM_APP + 1;
constexpr UINT actionDone = WM_APP + 2;
constexpr UINT_PTR iconRetry = 1;
constexpr UINT_PTR refreshHint = 2;
constexpr UINT_PTR iconLayout = 3;
constexpr UINT preferencesMessage = WM_APP + 7;
constexpr UINT updateDone = WM_APP + 8;
constexpr UINT requestIntro = WM_APP + 9;
constexpr UINT installedLaunch = WM_APP + 10;
constexpr UINT installedSettings = WM_APP + 11;
constexpr UINT settingsStatus = WM_APP + 12;
constexpr UINT maintenanceMessage = WM_APP + 13;
constexpr UINT maintenanceLaunched = WM_APP + 14;
constexpr UINT_PTR settingsTimer = 4;
constexpr DWORD settingsTimeout = 6000;
constexpr UINT_PTR updateTimer = 100;
enum Menu : UINT { refresh = 1, start, workbench, settings, stop, quit, mcpOn, mcpOff, web, webSettings,
                   exitAll = 11, preferWeb, trayOnly, autoHost, login, hide, minimize, desktopOnly,
                   preferDesktop, startMinimized, minimizedView, basicSettings, manageInstall,
                   checkUpdates = 100, fetchUpdate, applyUpdate, autoDownload, nextStart, remind,
                   notifyWindows, installWeb, installDesktop, updateTick, updateRead, updateBoot };

struct Completion {
  Menu action;
  std::string output;
  ivoraige::observer::Witness owner;
};

struct Mailbox {
  std::thread worker;
  std::mutex mutex;
  std::optional<Completion> result;
};

struct Handle {
  HANDLE value = nullptr;
  Handle() = default;
  explicit Handle(HANDLE handle) : value(handle) {}
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  ~Handle() { close(); }
  void close() {
    if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value);
    value = nullptr;
  }
};

struct Tray {
  bool managed = false, selectedVariant = false, managedDesktop = false, updating = false;
  std::wstring schedule, launcher;
  std::wstring installId, revision, basicBinary, feedback;
  bool machine = false, openingSetup = false;
  bool desktopSelected = false, webSelected = false, acknowledge = false;
  HANDLE receiptChanged = nullptr;
  Menu initial = refresh, queuedOpen = refresh;
  bool scheduled = false, activating = false, checkDue = true;
  bool introPending = false;
  std::shared_ptr<Handle> basicProcess;
  ULONGLONG settingsDeadline = 0;
  bool download = false, next = false, reminders = true, notifications = false;
  std::wstring version, updateText, notified;
  std::string phase;
  std::shared_ptr<Mailbox> updates = std::make_shared<Mailbox>();
  std::wstring node, bridge, dataDir, desktop;
  std::wstring generation, summary, key, startup;
  bool webInstalled = false, preferBrowser = false, iconOnly = false, launchHost = true;
  bool closeToTray = false, minimizeToTray = false, quitDesktopOnly = false;
  bool absent = false, minimized = false;
  bool canStart = false, canCheckStart = false, canOpen = false, activeTasks = false;
  notification::Icon* artwork = nullptr; // UI thread only
  notification::Mark mark = notification::Mark::idle;
  std::wstring checked;
  ULONGLONG checkedAt = 0;
  HANDLE hideEvent = nullptr, minimizeEvent = nullptr;
  ivoraige::observer::Process owner;
  ivoraige::observer::Witness witnessed;
  std::string retired;
  HANDLE cancel = nullptr, changed = nullptr;
  bool dirty = false;
  bool refreshing = false, closePending = false;
  const wchar_t* status = L"尚未查询";
  std::shared_ptr<Mailbox> mailbox = std::make_shared<Mailbox>();
  UINT taskbarCreated = 0;
  unsigned retries = 0;
  bool icon = false;
  bool busy = false;
  bool inMenu = false;
  bool canStop = false;
  int mcp = -1;
  bool smoke = false;
};

// Invert the Windows CRT's argv quoting rules; arguments are never sent to cmd.exe.
std::wstring quote(const std::wstring& input) {
  std::wstring out = L"\"";
  size_t backslashes = 0;
  for (const wchar_t ch : input) {
    if (ch == L'\\') { ++backslashes; continue; }
    out.append(ch == L'"' ? backslashes * 2 + 1 : backslashes, L'\\');
    out.push_back(ch);
    backslashes = 0;
  }
  out.append(backslashes * 2, L'\\');
  return out + L"\"";
}

std::string query(const std::wstring& binary, std::wstring command, DWORD timeout) {
  // Explicitly limit inheritance. The tray itself may have been launched
  // with other inheritable handles, including a caller's redirected output.
  SECURITY_ATTRIBUTES inheritable{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
  Handle reader, writer;
  if (!CreatePipe(&reader.value, &writer.value, &inheritable, 0) ||
      !SetHandleInformation(reader.value, HANDLE_FLAG_INHERIT, 0)) return {};
  Handle nul(CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                         &inheritable, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (nul.value == INVALID_HANDLE_VALUE) return {};
  SIZE_T bytes{};
  InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
  if (!bytes) return {};
  auto storage = std::make_unique<unsigned char[]>(bytes);
  const auto list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.get());
  if (!InitializeProcThreadAttributeList(list, 1, 0, &bytes)) return {};
  const std::unique_ptr<std::remove_pointer_t<LPPROC_THREAD_ATTRIBUTE_LIST>, decltype(&DeleteProcThreadAttributeList)>
    attributes(list, DeleteProcThreadAttributeList);
  HANDLE allowed[]{nul.value, writer.value};
  if (!UpdateProcThreadAttribute(attributes.get(), 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                 allowed, sizeof(allowed), nullptr, nullptr)) return {};
  STARTUPINFOEXW startup{};
  startup.lpAttributeList = attributes.get();
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = startup.StartupInfo.hStdError = nul.value;
  startup.StartupInfo.hStdOutput = writer.value;
  PROCESS_INFORMATION process{};
  if (!CreateProcessW(binary.c_str(), command.data(), nullptr, nullptr, TRUE,
                      CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
                      nullptr, nullptr, &startup.StartupInfo, &process)) return {};
  Handle child(process.hProcess), thread(process.hThread);
  writer.close();
  // Bridge writes one small line at exit; wait first, then peek to avoid blocking
  // if a broken/mismatched bridge left another writer open. Never kill an Owner.
  if (WaitForSingleObject(child.value, timeout) != WAIT_OBJECT_0) return {};
  DWORD code = 0, available = 0, read = 0;
  char output[1024];
  if (!GetExitCodeProcess(child.value, &code) || code != 0 ||
      !PeekNamedPipe(reader.value, nullptr, 0, nullptr, &available, nullptr) ||
      !available || available >= sizeof(output) ||
      !ReadFile(reader.value, output, available, &read, nullptr) || read != available ||
      output[read - 1] != '\n') return {};
  if (read >= 2 && output[read - 2] == '\r') --read;
  return std::string(output, read - 1);
}

std::string callBridge(const Tray& config, const wchar_t* action) {
  const auto target = config.retired.empty() ? config.generation :
    std::wstring(config.retired.begin(), config.retired.end());
  auto command = quote(config.node) + L" " + quote(config.bridge) + L" " + quote(action) +
    L" " + quote(config.dataDir) + L" " + quote(config.desktop) + L" " + quote(target);
  const DWORD timeout = !wcscmp(action, L"boot") ? 180'000 :
      wcsncmp(action, L"update-", 7) == 0 ? 150'000 : 40'000;
  auto response = query(config.node, std::move(command), timeout);
  if (response.empty() && !config.installId.empty()) {
    const std::wstring_view actionName(action);
    if (actionName == L"workbench" || actionName == L"settings" || actionName == L"workbench-minimized")
      return "window-failed";
    if (actionName == L"web" || actionName == L"web-settings") return "browser-failed";
  }
  return response.size() < 128 ? response : std::string{};
}

// A direct --settings launch needs its own visible window as well as an
// icon. Close the private reply pipe on failure even if the tray stays alive.
void registered(Tray& tray, bool success = true) {
  if (!tray.acknowledge) return;
  tray.acknowledge = false;
  const auto output = GetStdHandle(STD_OUTPUT_HANDLE);
  if (success) {
    DWORD written{};
    constexpr char ready[] = "tray-ready\n";
    WriteFile(output, ready, sizeof(ready) - 1, &written, nullptr);
  }
  SetStdHandle(STD_OUTPUT_HANDLE, nullptr);
  CloseHandle(output);
}

NOTIFYICONDATAW iconData(HWND window, const Tray& tray) {
  NOTIFYICONDATAW icon{};
  icon.cbSize = sizeof(icon);
  icon.hWnd = window;
  icon.uID = 1;
  icon.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
  icon.uCallbackMessage = trayMessage;
  icon.hIcon = tray.artwork->get(window, tray.busy && !tray.refreshing ? notification::Mark::active : tray.mark);
  const auto service = tray.mcp == 1 ? L"HTTP MCP 已开启" : tray.mcp == 0 ? L"HTTP MCP 已关闭" :
      tray.mcp == -2 ? L"HTTP MCP 不可用" : tray.mcp == -3 ? L"HTTP MCP 切换中" : L"";
  std::wstring tip = L"ivoraige · ";
  tip += tray.busy && !tray.refreshing ? L"正在处理…" : tray.status;
  if (!tray.feedback.empty() && tray.feedback != tray.status) tip += L"\n" + tray.feedback;
  if (!tray.summary.empty()) tip += L"\n" + tray.summary;
  if (*service) tip += std::wstring(L"\n") + service;
  if (!tray.checked.empty()) tip += L"\n更新于 " + tray.checked;
  StringCchCopyW(icon.szTip, ARRAYSIZE(icon.szTip), tip.c_str());
  return icon;
}

bool signalWindow(const Tray& tray, const wchar_t* intent);

void installIcon(HWND window, Tray& tray) {
  const bool previous = tray.icon;
  auto icon = iconData(window, tray);
  // TaskbarCreated may be repeated or arrive while the old entry is still live.
  // Explorer can keep the registration tip as the accessible name even
  // after an update. Don't leave stale counts or a previous state there.
  auto registration = icon;
  StringCchCopyW(registration.szTip, ARRAYSIZE(registration.szTip), L"ivoraige");
  const bool added = registration.hIcon && Shell_NotifyIconW(NIM_ADD, &registration);
  tray.icon = icon.hIcon && (Shell_NotifyIconW(NIM_MODIFY, &icon) || added);
  if (tray.icon) {
    if (!tray.settingsDeadline) registered(tray);
    icon.uVersion = NOTIFYICON_VERSION_4;
    Shell_NotifyIconW(NIM_SETVERSION, &icon);
    tray.retries = 0;
    KillTimer(window, iconRetry);
    if (tray.smoke) DestroyWindow(window);
    else SetTimer(window, iconLayout, 500, nullptr);
  } else if (tray.smoke) {
    if (tray.retries++ >= 10 || !SetTimer(window, iconRetry, 1000, nullptr)) DestroyWindow(window);
  } else {
    if (previous) signalWindow(tray, L"reveal");
    // Explorer may take longer than ten seconds. Keep the recovery path alive.
    SetTimer(window, iconRetry, tray.retries++ < 10 ? 1000 : 15000, nullptr);
  }
}

void updateIcon(HWND window, Tray& tray) {
  if (!tray.icon) return;
  auto icon = iconData(window, tray);
  if (!Shell_NotifyIconW(NIM_MODIFY, &icon)) installIcon(window, tray);
}

bool fileReady(const std::filesystem::path& path, DWORD forbidden = 0) {
  WIN32_FILE_ATTRIBUTE_DATA file{};
  return GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &file) &&
      !(file.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | forbidden)) && (file.nFileSizeHigh || file.nFileSizeLow);
}

bool webAssetsReady(const std::filesystem::path& dist) {
  for (const wchar_t* name : {L"index.html", L"app.js", L"app.css"}) {
    if (!fileReady(dist / L"web" / name)) return false;
  }
  return true;
}

void checkEntries(Tray& tray) {
  const auto dist = std::filesystem::path(tray.bridge).parent_path().parent_path() / L"dist";
  const bool pages = (tray.webSelected || tray.desktopSelected) && webAssetsReady(dist);
  tray.webInstalled = tray.webSelected && pages;
  const bool available = tray.desktopSelected && pages && fileReady(tray.desktop);
  if (tray.managedDesktop && !available) signalWindow(tray, L"reveal");
  tray.managedDesktop = available;
}

bool basicOnly(const Tray& tray) {
  return tray.installId.empty() ? !tray.webInstalled : !tray.desktopSelected && !tray.webSelected;
}

// Consume only the small projection produced by our own installed launcher.
// No path or command can be supplied by a forwarding tray or window message.
bool applyReceipt(Tray& tray, const std::wstring& text) try {
  namespace fs = std::filesystem;
  ivoraige::observer::Apartment apartment;
  const auto state = ivoraige::observer::JsonObject::Parse(text);
  const auto scope = state.GetNamedString(L"scope");
  if (scope != L"user" && scope != L"machine") return false;
  const bool machine = scope == L"machine";
  const std::wstring id(state.GetNamedString(L"installId"));
  const std::wstring revision(state.GetNamedString(L"revision"));
  const auto active = state.GetNamedObject(L"active");
  const std::wstring slot(active.GetNamedString(L"id"));
  const auto entries = active.GetNamedObject(L"entries");
  if (state.GetNamedNumber(L"format") != 2 || state.GetNamedString(L"product") != L"ivoraige" ||
      !ivoraige::observer::uuid(winrt::to_string(id)) || !ivoraige::observer::uuid(winrt::to_string(revision)) ||
      (!tray.installId.empty() && (tray.installId != id || tray.machine != machine)) || !entries.GetNamedBoolean(L"tray") ||
      slot.empty() || slot.front() == L'.' || slot.find_first_not_of(L"0123456789abcdef.-") != slot.npos) return false;
  const auto version = fs::path(tray.launcher).parent_path() / L"versions" / slot;
  const auto app = version / L"app";
  const auto bridge = app / L"tray" / L"bridge.mjs";
  if (tray.installId.empty() && _wcsicmp(bridge.c_str(), tray.bridge.c_str())) return false;
  // Relinquish the old handle without closing the user's draft. The old
  // window rechecks its own revision before every write.
  if (tray.revision != revision) tray.basicProcess.reset();
  tray.installId = id;
  tray.machine = machine;
  tray.revision = revision;
  tray.selectedVariant = true;
  tray.desktopSelected = entries.GetNamedBoolean(L"desktop");
  tray.webSelected = entries.GetNamedBoolean(L"web");
  tray.node = (version / L"runtime" / L"node.exe").wstring();
  tray.bridge = bridge.wstring();
  tray.desktop = tray.desktopSelected ? (app / L"dist/native/ivoraige-desktop.exe").wstring() : L"";
  tray.basicBinary = (app / L"dist/tray/ivoraige-settings.exe").wstring();
  checkEntries(tray);
  return SetEnvironmentVariableW(L"IVORAIGE_INSTALL_STATE", text.c_str()) &&
         SetEnvironmentVariableW(L"IVORAIGE_INSTALL_REVISION", revision.c_str()) &&
         SetEnvironmentVariableW(L"IVORAIGE_APP_ROOT", app.c_str());
} catch (...) { return false; }

bool hasDesktop(const Tray& tray) {
  if (tray.selectedVariant) return tray.managedDesktop;
  if (!tray.webInstalled || tray.desktop.empty()) return false;
  const auto attrs = GetFileAttributesW(tray.desktop.c_str());
  return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_DIRECTORY);
}

std::wstring eventName(const Tray& tray, const wchar_t* intent) {
  return L"Local\\ivoraige-" + std::wstring(intent) + L"-" + tray.key;
}

bool signalWindow(const Tray& tray, const wchar_t* intent) {
  Handle event(OpenEventW(EVENT_MODIFY_STATE, FALSE, eventName(tray, intent).c_str()));
  return event.value && SetEvent(event.value);
}

enum class Release { closed, cancelled, busy };

Release releaseWindows(const Tray& tray) {
  const auto name = eventName(tray, L"workbench");
  Handle live(OpenEventW(SYNCHRONIZE, FALSE, name.c_str()));
  if (!live.value) return GetLastError() == ERROR_FILE_NOT_FOUND ? Release::closed : Release::busy;

  // Only one request may own this reply pair. The desktop retains its handles
  // through the prompt, so a late answer cannot acknowledge a later request.
  const auto yes = eventName(tray, L"release-approved");
  const auto no = eventName(tray, L"release-cancelled");
  Handle approved(CreateEventW(nullptr, FALSE, FALSE, yes.c_str()));
  if (!approved.value || GetLastError() == ERROR_ALREADY_EXISTS) return Release::busy;
  Handle cancelled(CreateEventW(nullptr, FALSE, FALSE, no.c_str()));
  if (!cancelled.value || GetLastError() == ERROR_ALREADY_EXISTS) return Release::busy;
  if (!signalWindow(tray, L"release")) return Release::busy;
  live.close();
  HANDLE replies[] = { cancelled.value, approved.value };
  const auto answer = WaitForMultipleObjects(2, replies, FALSE, 30000);
  if (answer == WAIT_OBJECT_0) return Release::cancelled;
  if (answer != WAIT_OBJECT_0 + 1) return Release::busy;

  // Consent and actual teardown are both required before touching the owner.
  for (unsigned attempt = 0; attempt < 100; ++attempt) {
    Handle active(OpenEventW(SYNCHRONIZE, FALSE, name.c_str()));
    if (!active.value) return GetLastError() == ERROR_FILE_NOT_FOUND ? Release::closed : Release::busy;
    active.close();
    Sleep(50);
  }
  return Release::busy;
}

std::wstring prefKey(const Tray& tray) { return L"Software\\ivoraige\\Tray\\" + tray.key; }

bool readPreference(const Tray& tray, const wchar_t* name, bool fallback = false) {
  DWORD value = 0, bytes = sizeof(value);
  return RegGetValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), name, RRF_RT_REG_DWORD,
                      nullptr, &value, &bytes) == ERROR_SUCCESS ? value != 0 : fallback;
}

bool toggle(HWND window, Tray& tray, const wchar_t* name, bool& value, HANDLE event = nullptr) {
  const DWORD next = !value;
  if (RegSetKeyValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), name, REG_DWORD, &next, sizeof(next)) != ERROR_SUCCESS) {
    if (window) MessageBoxW(window, L"无法保存当前用户的偏好。", L"ivoraige", MB_OK | MB_ICONWARNING);
    return false;
  }
  value = !value;
  if (event) {
    if (value) SetEvent(event);
    else {
      ResetEvent(event);
      signalWindow(tray, L"reveal");
    }
  }
  return true;
}

std::wstring startupLink(const Tray& tray) {
  wchar_t path[MAX_PATH]{};
  if (FAILED(SHGetFolderPathW(nullptr, CSIDL_STARTUP, nullptr, SHGFP_TYPE_CURRENT, path))) return {};
  return std::wstring(path) + L"\\ivoraige-" + tray.key + L".lnk";
}

enum class LoginAction { check, enable, disable, toggle };

// A data domain can be shared by two installations. The filename alone
// never establishes ownership. Don't resolve the link or invoke its target.
bool loginLink(const Tray& tray, LoginAction action) {
  using enum LoginAction;
  if (tray.startup.empty()) return false;
  const auto path = tray.startup.c_str();
  const auto attributes = GetFileAttributesW(path);
  const bool exists = attributes != INVALID_FILE_ATTRIBUTES;
  if (!exists) {
    if (GetLastError() != ERROR_FILE_NOT_FOUND) return false;
    if (action == check || action == disable) return action == disable;
  } else if (attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) {
    return action == disable;
  }
  if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return false;
  const bool result = [&]() -> bool {
    winrt::com_ptr<IShellLinkW> link;
    winrt::com_ptr<IPersistStream> persist;
    winrt::com_ptr<IStream> stream;
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(link.put()))) ||
        FAILED(link->QueryInterface(IID_PPV_ARGS(persist.put()))) ||
        FAILED(CreateStreamOnHGlobal(nullptr, TRUE, stream.put()))) return false;
    wchar_t binary[32768]{};
    const auto length = GetModuleFileNameW(nullptr, binary, ARRAYSIZE(binary));
    if (!length || length >= ARRAYSIZE(binary)) return false;
    const auto target = tray.launcher.empty() ? binary : tray.launcher.c_str();
    const auto args = !tray.installId.empty() ? L"--login --data-dir " + quote(tray.dataDir) :
        !tray.launcher.empty() ? L"--login" : quote(tray.node) + L" " + quote(tray.bridge) + L" " + quote(tray.dataDir) +
        L" " + quote(tray.desktop) + L" " + tray.key + L" login \"\" default";
    constexpr DWORD limit = 1024 * 1024;
    FILE_DISPOSITION_INFO erase{ TRUE };
    DWORD transferred = 0;
    if (exists) {
      // Hold the very file we inspected through deletion, excluding writers
      // and replacement. Foreign or edited shortcuts are left untouched.
      const bool remove = action == disable || action == toggle;
      Handle input(CreateFileW(path, GENERIC_READ | (remove ? DELETE : 0), FILE_SHARE_READ,
                               nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
      BY_HANDLE_FILE_INFORMATION info{};
      if (input.value == INVALID_HANDLE_VALUE || !GetFileInformationByHandle(input.value, &info)) return false;
      if ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) || info.nFileSizeHigh ||
          !info.nFileSizeLow || info.nFileSizeLow > limit) return action == disable;
      std::vector<BYTE> bytes(info.nFileSizeLow);
      if (!ReadFile(input.value, bytes.data(), info.nFileSizeLow, &transferred, nullptr) ||
          transferred != info.nFileSizeLow || FAILED(stream->Write(bytes.data(), transferred, nullptr)) ||
          FAILED(stream->Seek({}, STREAM_SEEK_SET, nullptr))) return false;
      wchar_t savedTarget[32768]{}, savedArgs[32768]{};
      if (persist->Load(stream.get()) != S_OK ||
          link->GetPath(savedTarget, ARRAYSIZE(savedTarget), nullptr, SLGP_RAWPATH) != S_OK ||
          link->GetArguments(savedArgs, ARRAYSIZE(savedArgs)) != S_OK ||
          wcscmp(savedTarget, target) || args != savedArgs) return action == disable;
      return !remove || SetFileInformationByHandle(input.value, FileDispositionInfo, &erase, sizeof(erase));
    }
    // Save into memory first. CREATE_NEW also protects a simultaneous owner.
    STATSTG info{};
    if (FAILED(link->SetPath(target)) || FAILED(link->SetArguments(args.c_str())) ||
        FAILED(persist->Save(stream.get(), TRUE)) || FAILED(stream->Stat(&info, STATFLAG_NONAME)) ||
        info.cbSize.QuadPart > limit || !info.cbSize.LowPart || FAILED(stream->Seek({}, STREAM_SEEK_SET, nullptr))) return false;
    std::vector<BYTE> bytes(info.cbSize.LowPart);
    if (stream->Read(bytes.data(), info.cbSize.LowPart, nullptr) != S_OK) return false;
    Handle output(CreateFileW(path, GENERIC_WRITE | DELETE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (output.value == INVALID_HANDLE_VALUE) return false;
    if (WriteFile(output.value, bytes.data(), info.cbSize.LowPart, &transferred, nullptr) &&
        transferred == info.cbSize.LowPart) return true;
    SetFileInformationByHandle(output.value, FileDispositionInfo, &erase, sizeof(erase));
    return false;
  }();
  CoUninitialize();
  return result;
}

Menu preferred(const Tray& tray, bool config = false) {
  if (hasDesktop(tray) && !(tray.webInstalled && tray.preferBrowser)) return config ? settings : workbench;
  return tray.webInstalled ? (config ? webSettings : web) : refresh;
}

bool loginEnabled(const Tray& tray) {
  return loginLink(tray, LoginAction::check);
}

bool setStartupView(Tray& tray, Menu action) {
  if ((action == preferDesktop && !hasDesktop(tray)) || (action == preferWeb && !tray.webInstalled)) return false;
  const DWORD choice = action;
  if (RegSetKeyValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), L"StartupView", REG_DWORD,
                      &choice, sizeof(choice)) != ERROR_SUCCESS) return false;
  tray.iconOnly = action == trayOnly;
  tray.preferBrowser = action == preferWeb;
  return true;
}

// Fixed scalar messages only. The tray owns the Startup link and live window flags.
// Set an absolute value so stale views and repeated requests cannot invert a preference.
LRESULT preferences(Tray& tray, WPARAM field, LPARAM value) {
  const auto desktop = hasDesktop(tray);
  if (field) {
    if (tray.inMenu || (value != 0 && value != 1)) return 0;
    if ((field == hide || field == minimize || field == desktopOnly || field == startMinimized) && !desktop) return 0;
    if (field == autoHost && !tray.iconOnly && preferred(tray) != refresh) return 0;
    const bool enabled = value == 1;
    bool ok = false;
    switch (field) {
      case preferWeb: case preferDesktop: case trayOnly:
        ok = enabled && setStartupView(tray, static_cast<Menu>(field)); break;
      case login: ok = loginLink(tray, enabled ? LoginAction::enable : LoginAction::disable); break;
      case autoHost: ok = enabled == tray.launchHost || toggle(nullptr, tray, L"AutoHost", tray.launchHost); break;
      case hide: ok = enabled == tray.closeToTray || toggle(nullptr, tray, L"Hide", tray.closeToTray, tray.hideEvent); break;
      case minimize: ok = enabled == tray.minimizeToTray || toggle(nullptr, tray, L"Minimize", tray.minimizeToTray, tray.minimizeEvent); break;
      case startMinimized: ok = enabled == tray.minimized || toggle(nullptr, tray, L"StartMinimized", tray.minimized); break;
      case desktopOnly: ok = enabled == tray.quitDesktopOnly || toggle(nullptr, tray, L"DesktopOnly", tray.quitDesktopOnly); break;
      default: return 0;
    }
    if (!ok) return 0;
  }
  const auto view = preferred(tray);
  return 1 | (desktop << 1) | (tray.webInstalled << 2) | ((tray.iconOnly || view == refresh) << 3)
    | ((view == web) << 4) | (tray.launchHost << 5) | (loginEnabled(tray) << 6)
    | (tray.closeToTray << 7) | (tray.minimizeToTray << 8) | (tray.quitDesktopOnly << 9) | (tray.minimized << 10);
}

bool mcpAction(Menu action) { return action == mcpOn || action == mcpOff; }

// Never turn a menu selection into a toggle of a newer observation. The
// bridge verifies the displayed generation again before any mutation.
const wchar_t* mcpCommand(const Tray& tray, Menu action) {
  if (tray.generation.empty() || !tray.owner || WaitForSingleObject(tray.owner.get(), 0) != WAIT_TIMEOUT)
    return nullptr;
  if (tray.mcp == 0 && action == mcpOn) return L"mcp-on";
  if (tray.mcp == 1 && action == mcpOff) return L"mcp-off";
  return nullptr;
}

void updateLabel(Tray& tray, const std::string& version) {
  tray.version = version == "-" ? L"" : std::wstring(version.begin(), version.end());
  if (tray.phase == "pending") tray.updateText = L"下次完整启动时安装 " + tray.version;
  else if (tray.phase == "ready") tray.updateText = L"已下载 " + tray.version +
    (tray.installId.empty() ? L" · 安排安装" : tray.machine ? L" · 以管理员身份更新…" : L" · 现在更新…");
  else if (tray.phase == "available") tray.updateText = L"发现新版 " + tray.version + L" · 下载";
  else if (tray.phase == "current") tray.updateText = L"已是最新版本";
  else if (tray.phase == "opening") tray.updateText = L"正在打开更新程序…";
  else if (tray.phase == "failed") tray.updateText = L"更新未完成，请检查来源或重试";
  else if (tray.phase == "busy") tray.updateText = L"更新操作进行中";
  else tray.updateText.clear();
}

// A hint can wake the signed updater but cannot select a release or
// authorize a change. Never open SQLite or invoke the bridge to read it.
void loadSchedule(Tray& tray) {
  if (tray.schedule.empty()) return;
  Handle input(CreateFileW(tray.schedule.c_str(), GENERIC_READ,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
      FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  if (input.value == INVALID_HANDLE_VALUE) return;
  // Four preference bits, a receipt revision (legacy: active view), then
  // the scheduled bit. An old five-bit hint still supplies preferences.
  char bits[120]{};
  DWORD count{};
  if (!ReadFile(input.value, bits, sizeof(bits), &count, nullptr) ||
      (tray.installId.empty() ? (count != 5 && count != 6 && count != 41) : (count < 45 || count == sizeof(bits))) ||
      std::string_view(bits, 4).find_first_not_of("01") != std::string_view::npos) return;
  tray.download = bits[0] == '1';
  tray.next = bits[1] == '1';
  tray.reminders = bits[2] == '1';
  tray.notifications = bits[3] == '1';
  tray.scheduled = false;
  if (!tray.installId.empty()) {
    // The installed tray only displays status. The GUI launcher owns boot.
    tray.phase.clear();
    tray.updateText.clear();
    tray.checkDue = true;
    if (std::wstring(bits + 4, bits + 40) != tray.revision) return;
    std::istringstream fields(std::string(bits + 41, count - 41));
    std::string version;
    long long due{}, expires{};
    if (fields >> tray.phase >> version >> due >> expires && version.size() <= 26 &&
        version.find_first_not_of("0123456789.-") == version.npos) {
      const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::system_clock::now().time_since_epoch()).count();
      if (expires && expires <= now) return;
      tray.checkDue = due <= now;
      updateLabel(tray, version);
    }
    return;
  }
  if (!tray.launcher.empty()) {
    char revision[37]{};
    if (count == 41 && GetEnvironmentVariableA("IVORAIGE_INSTALL_REVISION", revision, 37) == 36 &&
        std::string_view(bits + 4, 36) == revision) tray.scheduled = bits[40] == '1';
  } else {
    tray.scheduled = bits[count - 1] == '1';
    if (count == 6 && (bits[4] == 'c' || bits[4] == 'w' || bits[4] == 'd')) {
      tray.selectedVariant = true;
      tray.managedDesktop = bits[4] == 'd';
      tray.webInstalled = bits[4] != 'c';
    }
  }
}

void configureUpdates(Tray& tray) {
  namespace fs = std::filesystem;
  const auto app = fs::path(tray.bridge).parent_path().parent_path();
  const auto target = app.parent_path().parent_path();
  if (tray.installId.empty() && GetFileAttributesW((target / L"installation.json").c_str()) != INVALID_FILE_ATTRIBUTES)
    tray.launcher = (target / L"ivoraige-setup.exe").wstring();
  try {
    wchar_t profile[32768];
    const auto length = GetEnvironmentVariableW(L"LOCALAPPDATA", profile, ARRAYSIZE(profile));
    if (!length || length >= ARRAYSIZE(profile)) return;
    if (!tray.installId.empty()) {
      tray.schedule = (fs::path(profile) / L"ivoraige-updates" / tray.installId / L"tray.hint").wstring();
      loadSchedule(tray);
      tray.notified = tray.version;
      return;
    }
    auto value = (tray.launcher.empty() ? app : target).wstring() + L'\0' + tray.dataDir;
    std::wstring lower(value.size() * 2, L'\0');
    const int size = LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_LOWERCASE, value.data(),
        static_cast<int>(value.size()), lower.data(), static_cast<int>(lower.size()), nullptr, nullptr, 0);
    if (!size) return;
    lower.resize(size);
    const auto id = ivoraige::observer::hashed(winrt::to_string(lower), true);
    tray.schedule = (fs::path(profile) / (L".ivoraige-updates-" + id) / L"tray.hint").wstring();
    loadSchedule(tray);
  } catch (...) { tray.schedule.clear(); }
}

void updateRequest(HWND window, Tray& tray, Menu action) {
  if (tray.updating) return;
  const wchar_t* command;
  switch (action) {
    case checkUpdates: command = L"update-check"; break;
    case fetchUpdate: command = L"update-download"; break;
    case applyUpdate: command = L"update-install"; break;
    case installWeb: command = L"update-web"; break;
    case installDesktop: command = L"update-desktop"; break;
    case autoDownload: command = tray.download ? L"update-download-off" : L"update-download-on"; break;
    case nextStart: command = tray.next ? L"update-nextStart-off" : L"update-nextStart-on"; break;
    case remind: command = tray.reminders ? L"update-remind-off" : L"update-remind-on"; break;
    case notifyWindows: command = tray.notifications ? L"update-windows-off" : L"update-windows-on"; break;
    case updateBoot: command = L"boot"; break;
    case updateTick: command = L"update-tick"; break;
    default: command = L"update-status"; break;
  }
  // Downloading an archive must not block window, host or exit commands.
  tray.updating = true;
  try {
    std::thread([window, config = tray, command, action] {
      Completion result{action, {}, {}};
      try { result.output = callBridge(config, command); } catch (...) {}
      {
        const std::lock_guard guard(config.updates->mutex);
        config.updates->result.emplace(std::move(result));
      }
      PostMessageW(window, updateDone, 0, 0);
    }).detach();
  } catch (...) { tray.updating = false; tray.updateText = L"无法检查更新"; }
}

void notifyUpdate(HWND window, Tray& tray) {
  if (tray.notifications && tray.reminders && tray.notified != tray.version &&
      (tray.phase == "ready" || tray.phase == "available")) {
    auto icon = iconData(window, tray);
    icon.uFlags = NIF_INFO;
    icon.dwInfoFlags = NIIF_INFO | NIIF_RESPECT_QUIET_TIME;
    StringCchCopyW(icon.szInfoTitle, ARRAYSIZE(icon.szInfoTitle), L"ivoraige");
    StringCchCopyW(icon.szInfo, ARRAYSIZE(icon.szInfo), tray.updateText.c_str());
    if (Shell_NotifyIconW(NIM_MODIFY, &icon)) tray.notified = tray.version;
  }
}

void updateResult(HWND window, Tray& tray, const Completion& result) {
  tray.updating = false;
  std::istringstream input(result.output);
  std::string version;
  input >> tray.phase >> version >> tray.download >> tray.next >> tray.reminders >> tray.notifications;
  if (!input || version.size() > 26 || version.find_first_not_of("0123456789.-") != version.npos) {
    tray.phase = "failed";
    version = "-";
  }
  updateLabel(tray, version);
  if (result.action == updateTick) notifyUpdate(window, tray);
  else if (!tray.version.empty()) tray.notified = tray.version;
  if (tray.phase != "opening" && (result.action == checkUpdates || result.action == installDesktop ||
      result.action == installWeb || result.action == applyUpdate || result.action == fetchUpdate))
    MessageBoxW(window, tray.updateText.c_str(), L"ivoraige", MB_OK | MB_ICONINFORMATION);
}

std::string explicitAction(const Tray& config, Menu action, const wchar_t* command) {
  if (config.retired.empty()) return callBridge(config, command);
  // A replacement may have appeared while the menu was open.
  // The normal launcher still arbitrates ownership after this check.
  const auto current = ivoraige::observer::observe(config.dataDir, config.cancel, nullptr, &config.witnessed);
  if (current != "retired " + config.retired) return "changed";
  return callBridge(config, action == start ? L"recover" : command);
}

void begin(HWND window, Tray& tray, Menu action) {
  if (!tray.installId.empty() && tray.refreshing &&
      (action == workbench || action == web || action == settings || action == webSettings)) {
    // A hover can start an observation just before the user clicks. Only
    // interrupt that read, never a requested operation or host mutation.
    tray.queuedOpen = action;
    SetEvent(tray.cancel);
    return;
  }
  if (tray.busy || tray.activating) return;
  const wchar_t* command = nullptr;
  if (action == trayOnly || action == preferWeb || action == preferDesktop) {
    if (!setStartupView(tray, action))
      MessageBoxW(window, L"无法保存启动选项。", L"ivoraige", MB_OK | MB_ICONWARNING);
    return;
  }
  switch (action) {
    case refresh: break;
    case minimizedView: command = L"workbench-minimized"; break;
    case startMinimized: toggle(window, tray, L"StartMinimized", tray.minimized); return;
    case web: command = L"web"; break;
    case webSettings: command = L"web-settings"; break;
    case autoHost: toggle(window, tray, L"AutoHost", tray.launchHost); return;
    case desktopOnly: toggle(window, tray, L"DesktopOnly", tray.quitDesktopOnly); return;
    case hide: toggle(window, tray, L"Hide", tray.closeToTray, tray.hideEvent); return;
    case minimize: toggle(window, tray, L"Minimize", tray.minimizeToTray, tray.minimizeEvent); return;
    case login:
      if (!loginLink(tray, LoginAction::toggle)) MessageBoxW(window, L"无法更改登录启动项。", L"ivoraige", MB_OK | MB_ICONWARNING);
      return;

    case start: command = L"start"; break;
    case settings: command = L"settings"; break;
    case workbench: command = L"workbench"; break;
    case mcpOn:
    case mcpOff:
      command = mcpCommand(tray, action);
      break;
    case stop:
    case exitAll:
      if (!tray.canStop && !(action == exitAll && (tray.absent || tray.quitDesktopOnly))) return;
      if (MessageBoxW(window, (std::wstring(action == exitAll && tray.quitDesktopOnly
          ? L"关闭本应用的桌面窗口？托盘和后台继续运行。"
          : action == exitAll
            ? L"关闭桌面窗口、停止当前后台并退出托盘？运行中的任务及其他入口将受影响。"
            : L"停止当前后台？将先关闭桌面窗口，正在运行的任务和其他入口将受影响。托盘保留。")
          + L"\n\n" + tray.dataDir).c_str(),
          L"ivoraige", MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING) != IDYES) return;
      command = L"stop";
      break;
    case quit: return;
  }
  if (!command && action != refresh) return;
  tray.refreshing = action == refresh;
  if (!tray.refreshing) tray.feedback.clear();
  if (tray.refreshing) {
    ResetEvent(tray.cancel);
    if (tray.changed) ResetEvent(tray.changed);
    KillTimer(window, refreshHint);
    tray.dirty = false;
  }
  tray.busy = true;
  updateIcon(window, tray);
  try {
    tray.mailbox->worker = std::thread([window, config = tray, command, action] {
      Completion result{action, {}, {}};
      if (action == refresh)
        result.output = ivoraige::observer::observe(config.dataDir, config.cancel, &result.owner, &config.witnessed);
      else try {
        if (action == exitAll || action == stop) {
          const auto release = releaseWindows(config);
          if (release == Release::cancelled) result.output = "window-cancelled";
          else if (release != Release::closed) result.output = "window-busy";
          else if (action == exitAll && config.quitDesktopOnly) result.output = "desktop-closed";
          else if (config.absent) result.output = ivoraige::observer::observe(config.dataDir, config.cancel, &result.owner);
          else result.output = callBridge(config, command);
        } else result.output = explicitAction(config, action, command);
      } catch (...) {}
      {
        const std::lock_guard guard(config.mailbox->mutex);
        config.mailbox->result.emplace(std::move(result));
      }
      // Never accept data or process pointers from a posted window message.
      PostMessageW(window, actionDone, 0, 0);
    });
  } catch (...) {
    tray.busy = tray.refreshing = false;
    tray.mark = notification::Mark::warning;
    tray.status = L"无法提交操作";
    updateIcon(window, tray);
  }
}

// Only the authenticated native observer may arm menu actions. A successful
// bridge response describes the requested state at readback, not a new target.
std::string applyObservation(Tray& tray, const Completion& result) {
  // Opening or closing a view does not invalidate the observed task counts.
  if (result.action != refresh && !mcpAction(result.action)) {
    if (result.output == "stopped") tray.summary.clear();
    return result.output.substr(0, result.output.find_first_of(" \r\n"));
  }
  const auto previousGeneration = tray.generation;
  tray.generation.clear();
  tray.summary.clear();
  tray.canStop = false;
  tray.canStart = tray.canOpen = tray.activeTasks = false;
  tray.mcp = -1;
  std::istringstream fields(result.output);
  std::string state, gen;
  fields >> state >> gen;
  tray.absent = state == "absent";
  tray.canStart = result.action == refresh && (tray.absent || state == "temporary");
  // A tray-only login may have no handle from the preceding Windows session.
  // Offer a check on demand. Only the bridge can verify the missing pipe and
  // free writer lease. This observation grants no control over a live owner.
  tray.canCheckStart = result.action == refresh && result.output == "unknown" &&
                       !tray.witnessed.process && !result.owner.process;
  tray.canOpen = result.action == refresh && tray.absent;
  if (result.action == refresh) {
    tray.retired.clear();
    if (result.owner.process || tray.absent || state == "temporary") {
      tray.witnessed = result.owner;
      tray.owner = result.owner.process;
    }
    // Keep watching the authenticated handle through transient read failures.
    // Recovery grants no authority to stop, switch MCP or confirm shutdown.
    if (state == "retired" && ivoraige::observer::uuid(gen)) {
      tray.owner.reset();
      tray.retired = gen;
      tray.canStart = tray.canOpen = true;
      return state;
    }
  }
  if (!ivoraige::observer::uuid(gen) || !tray.owner ||
      WaitForSingleObject(tray.owner.get(), 0) != WAIT_TIMEOUT)
    return state == "ready" ? "unknown" : state;
  const std::wstring generation(gen.begin(), gen.end());
  if (mcpAction(result.action) && previousGeneration != generation) return "changed";
  if (state == "ready") {
    int mcp, running, queued;
    DWORD pid{};
    if (!(fields >> mcp >> running >> queued >> pid) || !(fields >> std::ws).eof() ||
        mcp < -3 || mcp > 1 || running < -1 || queued < -1 || !pid || pid != GetProcessId(tray.owner.get()))
      return "unknown";
    if (mcpAction(result.action) && mcp != (result.action == mcpOn ? 1 : 0)) return "mcp-failed";
    tray.activeTasks = running > 0 || queued > 0;
    if (running >= 0 && queued >= 0)
      tray.summary = L"运行中 " + std::to_wstring(running) + L" · 排队 " + std::to_wstring(queued);
    if (result.action == refresh) tray.mcp = mcp;
  }
  if (result.action == refresh) {
    tray.generation = generation;
    tray.canOpen = state == "ready";
    tray.canStop = state == "ready" || state == "failed" || state == "draining" || state == "stopping";
  }
  return state;
}

void scheduleRefresh(HWND window, Tray& tray) {
  if (!tray.dirty) tray.dirty = SetTimer(window, refreshHint, 250, nullptr) != 0;
}

// Keep a launch result visible through the ordinary background-status refresh.
const wchar_t* launchResult(const std::string& state) {
  if (state == "window-ready") return L"桌面窗口已打开或激活";
  if (state == "window-failed") return L"桌面启动失败，请检查或修复安装";
  if (state == "window-timeout") return L"尚未确认桌面窗口已打开，请稍后重试";
  if (state == "webview-missing") return L"请安装或修复 Microsoft Edge WebView2 运行时";
  if (state == "host-permissions") return L"无法访问数据目录，请检查目录权限";
  if (state == "window-cancelled") return L"已取消窗口操作";
  if (state == "browser-failed") return L"无法打开浏览器，请检查默认浏览器";
  if (state == "entry-removed") return L"此入口已移除，请在安装维护中重新添加";
  if (state == "repair-desktop") return L"桌面工作台文件缺失，请修复安装";
  if (state == "repair-web") return L"Web 工作台文件缺失，请修复安装";
  if (state == "opening-web") return L"已请求打开浏览器";
  return nullptr;
}

void complete(HWND window, Tray& tray, const Completion& result) {
  tray.mailbox->worker.join();
  tray.busy = tray.refreshing = false;
  if (tray.closePending) { DestroyWindow(window); return; }
  if (tray.queuedOpen != refresh) {
    const auto next = std::exchange(tray.queuedOpen, refresh);
    ResetEvent(tray.cancel);
    begin(window, tray, next);
    return;
  }
  const auto state = applyObservation(tray, result);
  if (result.action == exitAll && (state == "stopped" || (tray.absent && state == "absent"))) {
    DestroyWindow(window);
    return;
  }
  using notification::Mark;
  tray.mark = Mark::warning;
  if (result.action == refresh) {
    SYSTEMTIME now{};
    GetLocalTime(&now);
    wchar_t stamp[16]{};
    StringCchPrintfW(stamp, ARRAYSIZE(stamp), L"%02u:%02u:%02u", now.wHour, now.wMinute, now.wSecond);
    tray.checked = stamp;
    tray.checkedAt = GetTickCount64();
  }
  if (state == "absent" || state == "stopped" || state == "desktop-closed") tray.mark = Mark::idle;
  if (state == "starting" || state == "pending-start" || state == "draining" || state == "stopping" ||
      state == "pending-stop" || state == "temporary" || state == "opening" || state == "opening-web")
    tray.mark = Mark::active;
  if (const auto message = launchResult(state)) {
    tray.status = message;
    if (state == "window-ready" || state == "opening-web" || state == "window-cancelled")
      tray.mark = tray.activeTasks ? Mark::active : Mark::idle;
    if (state != "window-cancelled" || (result.action != stop && result.action != exitAll))
      tray.feedback = message;
  } else if (state == "desktop-closed") {
    if (tray.activeTasks) tray.mark = Mark::active;
    tray.status = L"桌面已关闭";
  }
  else if (state == "window-busy") tray.status = L"窗口未关闭，已保留后台";
  else if (state == "no-web") tray.status = L"Web 工作台不可用";
  else if (state == "ready") {
    if (result.action != refresh) {
      tray.mark = Mark::active;
      tray.status = L"正在核实后台状态";
    } else if (tray.summary.empty()) tray.status = L"后台可用 · 任务状态未知";
    else {
      tray.mark = tray.activeTasks || tray.mcp == -3 ? Mark::active : Mark::idle;
      tray.status = tray.activeTasks ? L"正在处理任务" : L"后台空闲";
    }
  } else if (state == "absent") tray.status = L"无常驻后台";
  else if (state == "starting" || state == "pending-start") tray.status = L"启动中或尚未确认";
  else if (state == "start-failed") tray.status = L"宿主启动失败；可从终端查看错误";
  else if (state == "draining" || state == "stopping" || state == "pending-stop") tray.status = L"停止中或尚未确认";
  else if (state == "blocked") tray.status = L"停止受阻；请检查本机宿主";
  else if (state == "failed") tray.status = L"宿主报告故障";
  else if (state == "stopped") tray.status = L"原宿主已退出";
  else if (state == "stopped-unconfirmed") tray.status = L"原宿主已退出，清理结果未知";
  else if (state == "retired") tray.status = L"原后台已退出，可重新启动";
  else if (state == "temporary") tray.status = L"检测到临时命令登记，可尝试启动";
  else if (state == "changed") tray.status = L"宿主已变更，请刷新状态";
  else if (state == "mcp-failed") tray.status = L"未确认 HTTP MCP 已切换，请刷新状态";
  else if (state == "no-desktop") tray.status = L"桌面端不可用";
  else if (state == "opening") tray.status = L"已请求打开桌面窗口";
  else tray.status = L"无法确认宿主状态";
  updateIcon(window, tray);
  if (result.action != refresh) scheduleRefresh(window, tray);
  if (state == "window-cancelled") return;
  if ((result.action == exitAll && state != "desktop-closed") || (result.action == stop && state != "stopped") || (mcpAction(result.action) && state != "ready"))
    MessageBoxW(window, tray.status, L"ivoraige 宿主", MB_OK | MB_ICONINFORMATION);
}

void quitTray(HWND window, Tray& tray) {
  if (tray.activating) { tray.closePending = true; return; }
  if (tray.refreshing) {
    tray.closePending = true;
    SetEvent(tray.cancel);
  } else if (!tray.busy) DestroyWindow(window);
}

struct BasicWindow { DWORD pid; HWND handle = nullptr; };
BOOL CALLBACK findBasic(HWND window, LPARAM target) {
  auto& search = *reinterpret_cast<BasicWindow*>(target);
  DWORD pid = 0;
  GetWindowThreadProcessId(window, &pid);
  if (pid != search.pid || !IsWindowVisible(window) || GetWindow(window, GW_OWNER)) return TRUE;
  search.handle = window;
  return FALSE;
}

enum BasicReply : LRESULT { basicFailed = 0, basicPending, basicReady };

// Never block the resident message loop. The settings process queries this
// same tray for startup preferences before it can display its first window.
BasicReply basicWindow(const Tray& tray) {
  if (!tray.basicProcess || WaitForSingleObject(tray.basicProcess->value, 0) != WAIT_TIMEOUT)
    return basicFailed;
  BasicWindow found{GetProcessId(tray.basicProcess->value)};
  EnumWindows(findBasic, reinterpret_cast<LPARAM>(&found));
  if (!found.handle || IsHungAppWindow(found.handle)) return basicPending;
  if (IsIconic(found.handle)) {
    ShowWindowAsync(found.handle, SW_RESTORE);
    return basicPending;
  }
  SetForegroundWindow(found.handle);
  return basicReady;
}

// Only a user opening a managed installation can offer the introduction.
// Explorer restarts and periodic status reads never request a new window.
bool openBasic(HWND window, Tray& tray, bool first) {
  if (tray.launcher.empty() || !basicOnly(tray) || tray.closePending || tray.activating) return false;
  if (first && (tray.iconOnly || readPreference(tray, L"BasicPromptShown"))) return false;
  if (tray.basicProcess && WaitForSingleObject(tray.basicProcess->value, 0) == WAIT_TIMEOUT) {
    if (!first) basicWindow(tray);
    return true;
  }
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION process{};
  const auto& binary = tray.installId.empty() ? tray.launcher : tray.basicBinary;
  auto command = quote(binary) + (first ? L" --basic-settings --first" : L" --basic-settings");
  if (!CreateProcessW(binary.c_str(), command.data(), nullptr, nullptr, FALSE,
                      CREATE_NO_WINDOW, nullptr, nullptr, &startup, &process)) {
    tray.status = L"无法打开基础设置，请检查或修复安装";
    tray.feedback = tray.status;
    updateIcon(window, tray);
    return false;
  }
  Handle thread(process.hThread);
  tray.basicProcess = std::make_shared<Handle>(process.hProcess);
  return true;
}

void offerBasic(HWND window, Tray& tray) {
  if (!tray.introPending || !tray.icon || tray.busy || tray.activating || tray.inMenu) return;
  tray.introPending = false;
  openBasic(window, tray, true);
}

bool refreshReceipt(Tray& tray) {
  const auto state = query(tray.launcher, quote(tray.launcher) + L" --tray-state", 2500);
  return !state.empty() && applyReceipt(tray, std::wstring(state.begin(), state.end()));
}

struct ReceiptWatch {
  HANDLE value = INVALID_HANDLE_VALUE;
  ~ReceiptWatch() { if (value != INVALID_HANDLE_VALUE) FindCloseChangeNotification(value); }

  bool start(Tray& tray) {
    const auto folder = std::filesystem::path(tray.launcher).parent_path() / L"maintenance";
    value = FindFirstChangeNotificationW(folder.c_str(), FALSE,
        FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE);
    if (value != INVALID_HANDLE_VALUE) tray.receiptChanged = value;
    // A commit between the launcher's snapshot and arming this watch would
    // otherwise be invisible until a second commit. Reconcile once at startup.
    return refreshReceipt(tray);
  }
};

// Watch the containing directory, not a handle to the old receipt. Atomic
// replacement must be visible even when a menu was open throughout the change.
bool synchronize(HWND window, Tray& tray, bool changed = false) {
  if (tray.installId.empty()) return true;
  if (tray.receiptChanged && WaitForSingleObject(tray.receiptChanged, 0) == WAIT_OBJECT_0) {
    changed = true;
    if (!FindNextChangeNotification(tray.receiptChanged)) tray.receiptChanged = nullptr;
  }
  if (!changed && tray.receiptChanged) return true;
  if (!refreshReceipt(tray)) {
    // Removed, replaced by another installation, or no valid record. Do not
    // fall back to a previous version or retain its hide-to-tray flags.
    tray.closePending = true;
    signalWindow(tray, L"reveal");
    if (tray.inMenu) EndMenu();
    else quitTray(window, tray);
    return false;
  }
  tray.quitDesktopOnly = hasDesktop(tray) && readPreference(tray, L"DesktopOnly");
  tray.queuedOpen = refresh;
  if (!basicOnly(tray)) tray.introPending = false;
  tray.feedback.clear();
  updateIcon(window, tray);
  return true;
}

// Open only the installed maintenance wizard. Do not look up a command in
// the registry, shell, current directory or PATH, or forward caller arguments.
HANDLE launchMaintenance(const Tray& tray) try {
  const std::filesystem::path launcher(tray.launcher);
  if (tray.installId.empty() || !launcher.is_absolute()) return nullptr;
  const auto folder = launcher.parent_path() / L"maintenance";
  const auto exe = folder / L"ivoraige-setup.exe";
  if ((GetFileAttributesW(folder.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT) ||
      !fileReady(exe, FILE_ATTRIBUTE_REPARSE_POINT)) return nullptr;
  // An inherited working directory in the outgoing version would keep it in use.
  wchar_t system[MAX_PATH + 1]{};
  const auto length = GetSystemDirectoryW(system, ARRAYSIZE(system));
  if (!length || length >= ARRAYSIZE(system)) return nullptr;
  auto args = quote(exe.wstring()) + (tray.machine ? L" /ALLUSERS" : L" /CURRENTUSER");
  STARTUPINFOW startup{sizeof(startup)};
  PROCESS_INFORMATION process{};
  if (!CreateProcessW(exe.c_str(), args.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                      nullptr, system, &startup, &process)) return nullptr;
  CloseHandle(process.hThread);
  return process.hProcess;
} catch (...) { return nullptr; }

void openMaintenance(HWND window, Tray& tray) {
  if (tray.installId.empty() || tray.openingSetup) return;
  tray.openingSetup = true;
  tray.feedback.clear();
  try {
    // Never keep the installer handle open or wait for the wizard on exit.
    std::thread([window, config = tray] {
      Handle process(launchMaintenance(config));
      PostMessageW(window, maintenanceLaunched, process.value != nullptr, 0);
    }).detach();
  } catch (...) { PostMessageW(window, maintenanceLaunched, 0, 0); }
}

void showMenu(HWND window, Tray& tray, WPARAM position) {
  if (tray.inMenu || !synchronize(window, tray)) return;
  if (!tray.installId.empty()) checkEntries(tray);
  if (tray.managed && !tray.installId.empty() && !tray.updating) loadSchedule(tray);
  auto menu = CreatePopupMenu();
  if (!menu) return;
  tray.inMenu = true;
  const auto displayed = tray.generation;
  const auto revision = tray.revision;
  const UINT enabled = tray.busy || tray.activating ? MF_GRAYED : MF_ENABLED;
  const auto view = preferred(tray);
  std::wstring title = tray.busy ? (tray.refreshing ? L"正在刷新…" : L"正在处理…") : tray.status;
  if (!tray.busy && !tray.checked.empty()) title += L"  " + tray.checked;
  AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, title.c_str());
  if (!tray.feedback.empty() && tray.feedback != tray.status)
    AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, tray.feedback.c_str());
  if (!tray.summary.empty()) AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, tray.summary.c_str());
  AppendMenuW(menu, MF_STRING | enabled, refresh, L"刷新状态");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  if (basicOnly(tray) && !tray.launcher.empty())
    AppendMenuW(menu, MF_STRING | (tray.activating ? MF_GRAYED : MF_ENABLED), basicSettings, L"基础设置…");
  if (tray.desktopSelected && !hasDesktop(tray))
    AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, launchResult("repair-desktop"));
  if (tray.webSelected && !tray.webInstalled)
    AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, launchResult("repair-web"));
  if (view != refresh) {
    const UINT open = !tray.installId.empty() && tray.refreshing ? MF_ENABLED :
        (tray.canOpen || (!tray.installId.empty() && tray.canCheckStart)) ? enabled : MF_GRAYED;
    AppendMenuW(menu, MF_STRING | open, view, L"打开工作台");
    AppendMenuW(menu, MF_STRING | open, preferred(tray, true), L"打开设置");
    if (hasDesktop(tray) && tray.webInstalled)
      AppendMenuW(menu, MF_STRING | open, view == web ? workbench : web,
                  view == web ? L"用桌面打开" : L"用浏览器打开");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  }
  if (tray.canStart) AppendMenuW(menu, MF_STRING | enabled, start, L"启动后台");
  else if (tray.canCheckStart) AppendMenuW(menu, MF_STRING | enabled, start, L"检查并启动后台");
  const auto action = tray.mcp == 1 ? mcpOff : mcpOn;
  if (tray.canStop && tray.mcp != -2) {
    const auto label = tray.mcp == 1 ? L"关闭 HTTP MCP" : tray.mcp == 0 ? L"开启 HTTP MCP" :
                       tray.mcp == -3 ? L"HTTP MCP 正在切换…" : L"HTTP MCP 状态未知";
    AppendMenuW(menu, MF_STRING | (mcpCommand(tray, action) ? enabled : MF_GRAYED), action, label);
  }
  if (tray.canStop) AppendMenuW(menu, MF_STRING | enabled, stop, L"停止后台…");
  const auto startup = CreatePopupMenu();
  auto option = [&](HMENU target, Menu id, const wchar_t* title, bool checked) {
    AppendMenuW(target, MF_STRING | (checked ? MF_CHECKED : MF_UNCHECKED), id, title);
  };
  if (view != refresh) {
    if (hasDesktop(tray)) AppendMenuW(startup, MF_STRING, preferDesktop, L"打开桌面工作台");
    if (tray.webInstalled) AppendMenuW(startup, MF_STRING, preferWeb, L"打开 Web 工作台");
    AppendMenuW(startup, MF_STRING, trayOnly, L"仅显示托盘");
    const auto selected = tray.iconOnly ? trayOnly : view == web ? preferWeb : preferDesktop;
    CheckMenuRadioItem(startup, 0, GetMenuItemCount(startup) - 1,
                       tray.iconOnly ? GetMenuItemCount(startup) - 1 :
                       selected == preferWeb && hasDesktop(tray) ? 1 : 0, MF_BYPOSITION);
    AppendMenuW(startup, MF_SEPARATOR, 0, nullptr);
  }
  if (tray.iconOnly || view == refresh) option(startup, autoHost, L"同时启动后台", tray.launchHost);
  if (!tray.iconOnly && view == workbench) option(startup, startMinimized, L"启动时最小化桌面", tray.minimized);
  option(startup, login, L"登录时自动启动", loginEnabled(tray));
  AppendMenuW(menu, MF_POPUP | enabled, reinterpret_cast<UINT_PTR>(startup), L"启动");
  if (hasDesktop(tray)) {
    const auto windows = CreatePopupMenu();
    option(windows, hide, L"关闭主窗时隐藏到托盘", tray.closeToTray);
    option(windows, minimize, L"最小化主窗时隐藏到托盘", tray.minimizeToTray);
    option(windows, desktopOnly, L"退出时仅关闭桌面", tray.quitDesktopOnly);
    AppendMenuW(menu, MF_POPUP | enabled, reinterpret_cast<UINT_PTR>(windows), L"窗口与退出");
  }
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  if (!tray.installId.empty())
    AppendMenuW(menu, MF_STRING | (tray.openingSetup ? MF_GRAYED : MF_ENABLED), manageInstall, L"修改或修复安装…");
  if (tray.managed && tray.installId.empty() && !tray.webInstalled) {
    AppendMenuW(menu, MF_STRING | (tray.updating ? MF_GRAYED : MF_ENABLED), installDesktop, L"安装桌面工作台…");
    AppendMenuW(menu, MF_STRING | (tray.updating ? MF_GRAYED : MF_ENABLED), installWeb, L"安装 Web 工作台…");
  }
  if (tray.managed) {
    const auto updates = CreatePopupMenu();
    if (!tray.updateText.empty()) {
      const bool actionable = tray.phase == "ready" || tray.phase == "available";
      AppendMenuW(updates, MF_STRING | (actionable ? MF_ENABLED : MF_GRAYED),
                  tray.phase == "ready" ? applyUpdate : fetchUpdate, tray.updateText.c_str());
    }
    if (!tray.installId.empty() && tray.phase == "ready")
      AppendMenuW(updates, MF_STRING, fetchUpdate, L"重新下载更新");
    AppendMenuW(updates, MF_STRING, checkUpdates, L"检查更新");
    AppendMenuW(updates, MF_SEPARATOR, 0, nullptr);
    option(updates, autoDownload, L"自动下载", tray.download);
    if (tray.installId.empty() || (!tray.machine && (tray.desktopSelected || tray.webSelected)))
      option(updates, nextStart, L"下载后在下次完整启动时安装", tray.next);
    option(updates, remind, L"有新版时提醒", tray.reminders);
    if (tray.reminders) option(updates, notifyWindows, L"同时显示 Windows 通知", tray.notifications);
    AppendMenuW(menu, MF_POPUP | (tray.updating ? MF_GRAYED : MF_ENABLED),
                reinterpret_cast<UINT_PTR>(updates), tray.updating ? L"正在处理更新…" : L"更新");
  }
  AppendMenuW(menu, MF_STRING | (tray.refreshing ? MF_ENABLED : enabled), quit, tray.owner ? L"退出托盘（保留后台）" : L"退出托盘");
  AppendMenuW(menu, MF_STRING | (tray.canStop || tray.absent || tray.quitDesktopOnly ? enabled : MF_GRAYED),
              exitAll, tray.quitDesktopOnly ? L"仅退出桌面…" : L"退出 ivoraige…");
  POINT cursor{GET_X_LPARAM(position), GET_Y_LPARAM(position)};
  if (!position || (cursor.x == -1 && cursor.y == -1)) {
    RECT area{};
    if (notification::bounds(window, area)) cursor = {(area.left + area.right) / 2, area.top};
    else GetCursorPos(&cursor);
  }
  // Position the owner before the native menu computes its text metrics.
  SetWindowPos(window, nullptr, cursor.x, cursor.y, 1, 1, SWP_NOACTIVATE | SWP_NOZORDER);
  SetForegroundWindow(window);
  const auto selected = static_cast<UINT>(TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                                                       cursor.x, cursor.y, 0, window, nullptr));
  PostMessageW(window, WM_NULL, 0, 0);
  DestroyMenu(menu);
  auto icon = iconData(window, tray);
  Shell_NotifyIconW(NIM_SETFOCUS, &icon);
  tray.inMenu = false;
  if (tray.closePending) { quitTray(window, tray); return; }
  if (!synchronize(window, tray) || revision != tray.revision) return;
  if (selected == manageInstall) { openMaintenance(window, tray); return; }
  if (tray.managed && selected >= checkUpdates && selected <= installDesktop)
    updateRequest(window, tray, static_cast<Menu>(selected));
  else if (selected == basicSettings) openBasic(window, tray, false);
  else if (selected == quit) quitTray(window, tray);
  else if ((selected >= refresh && selected < stop) || selected == web || selected == webSettings ||
           (selected >= preferWeb && selected <= startMinimized)) begin(window, tray, static_cast<Menu>(selected));
  else if (displayed == tray.generation && (selected == stop || selected == exitAll || selected == action))
    begin(window, tray, static_cast<Menu>(selected));
  offerBasic(window, tray);
}

LRESULT CALLBACK windowProc(HWND window, UINT message, WPARAM wp, LPARAM lp) {
  if (message == WM_NCCREATE) {
    const auto create = reinterpret_cast<const CREATESTRUCTW*>(lp);
    SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(create->lpCreateParams));
  }
  auto tray = reinterpret_cast<Tray*>(GetWindowLongPtrW(window, GWLP_USERDATA));
  if (!tray) return DefWindowProcW(window, message, wp, lp);
  if (tray->taskbarCreated && message == tray->taskbarCreated) {
    tray->retries = 0;
    installIcon(window, *tray);
    return 0;
  }
  if (message == preferencesMessage) {
    // Read-only, bounded check before hiding a desktop. Never start a helper
    // or write preferences in this synchronous request.
    if (!wp && lp == 1) {
      if (!tray->icon || tray->closePending || !hasDesktop(*tray)) return 0;
      return (tray->closeToTray << 7) | (tray->minimizeToTray << 8);
    }
    return synchronize(window, *tray) ? preferences(*tray, wp, lp) : 0;
  }
  switch (message) {
    case maintenanceLaunched:
      if (!tray->openingSetup) return 0;
      tray->openingSetup = false;
      if (!wp) {
        tray->feedback = L"无法打开维护程序，请重新下载 ivoraige 安装包";
        tray->mark = notification::Mark::warning;
      }
      updateIcon(window, *tray);
      return 0;
    case maintenanceMessage:
      // Only release the icon. The maintenance worker negotiates each
      // desktop and the host separately before replacing any files.
      if (wp != GetCurrentProcessId() || (lp != 0 && lp != 1) ||
          tray->installId.empty() || !tray->icon || tray->inMenu || tray->busy ||
          tray->activating || tray->updating || tray->closePending || tray->settingsDeadline ||
          (tray->basicProcess && WaitForSingleObject(tray->basicProcess->value, 0) != WAIT_OBJECT_0))
        return 0;
      if (lp == 1 && !DestroyWindow(window)) return 0;
      return 0x6976;
    case requestIntro:
      if (tray->installId.empty()) {
        tray->introPending = true;
        offerBasic(window, *tray);
        return 0;
      }
      [[fallthrough]];
    case installedLaunch:
    case installedSettings:
    case settingsStatus:
      if (tray->installId.empty() || static_cast<size_t>(lp) != std::hash<std::wstring>{}(tray->installId) ||
          !synchronize(window, *tray, wp != std::hash<std::wstring>{}(tray->revision)) ||
          wp != std::hash<std::wstring>{}(tray->revision) || !tray->icon) return 0;
      if (message == requestIntro) {
        tray->introPending = true;
        offerBasic(window, *tray);
      }
      if (message == installedSettings && !openBasic(window, *tray, false)) return basicFailed;
      return message == installedSettings || message == settingsStatus ? basicWindow(*tray) : 1;
    case WM_DPICHANGED: case WM_SETTINGCHANGE: case WM_THEMECHANGED: case WM_DISPLAYCHANGE:
      SetTimer(window, iconLayout, 200, nullptr);
      return 0;
    case updateDone: {
      std::optional<Completion> result;
      {
        const std::lock_guard guard(tray->updates->mutex);
        result.swap(tray->updates->result);
      }
      if (result && result->action == updateBoot) {
        tray->activating = tray->updating = false;
        if (tray->closePending) { DestroyWindow(window); return 0; }
        const auto& active = result->output;
        if (active == "base" || active == "desktop" || active == "web" || active == "core") {
          tray->selectedVariant = active != "base";
          tray->managedDesktop = active == "desktop";
          if (active != "base") tray->webInstalled = tray->managedDesktop || active == "web";
          begin(window, *tray, tray->initial);
        } else {
          tray->status = L"无法确认版本，请重试或运行维护程序";
          updateIcon(window, *tray);
        }
      } else if (result) updateResult(window, *tray, *result);
      return 0;
    }
    case WM_TIMER:
      if (wp == updateTimer) {
        SetTimer(window, updateTimer, 3600000, nullptr);
        if (tray->managed && tray->icon && !tray->inMenu && !tray->updating) {
          loadSchedule(*tray);
          if (tray->checkDue && (tray->download || tray->reminders)) updateRequest(window, *tray, updateTick);
          else if (!tray->installId.empty()) notifyUpdate(window, *tray);
        }
        return 0;
      }
      if (wp == iconLayout) {
        KillTimer(window, iconLayout);
        updateIcon(window, *tray);
        return 0;
      }

      if (wp == settingsTimer) {
        const auto status = basicWindow(*tray);
        if (status == basicPending && GetTickCount64() < tray->settingsDeadline) return 0;
        KillTimer(window, settingsTimer);
        tray->settingsDeadline = 0;
        if (status != basicReady || tray->icon) registered(*tray, status == basicReady);
        return 0;
      }
      if (wp == iconRetry) { installIcon(window, *tray); offerBasic(window, *tray); return 0; }
      if (wp == refreshHint && tray->dirty) {
        if (!tray->busy && !tray->inMenu) begin(window, *tray, refresh);
        return 0;
      }
      break;
    case trayMessage:
      if (LOWORD(lp) == NIN_POPUPOPEN && !tray->busy && !tray->inMenu &&
          GetTickCount64() - tray->checkedAt > 5000) begin(window, *tray, refresh);
      if (LOWORD(lp) == WM_CONTEXTMENU || LOWORD(lp) == NIN_SELECT || LOWORD(lp) == NIN_KEYSELECT ||
          LOWORD(lp) == WM_RBUTTONUP) showMenu(window, *tray, wp);
      return 0;
    case actionDone: {
      std::optional<Completion> result;
      {
        const std::lock_guard guard(tray->mailbox->mutex);
        result.swap(tray->mailbox->result);
      }
      if (result) {
        complete(window, *tray, *result);
        if (IsWindow(window)) offerBasic(window, *tray);
      }
      return 0;
    }
    case WM_CLOSE:
      if (!tray->inMenu) quitTray(window, *tray);
      return 0;
    case WM_DESTROY: {
      tray->closePending = true;
      signalWindow(*tray, L"reveal");
      KillTimer(window, updateTimer);
      KillTimer(window, settingsTimer);
      KillTimer(window, iconRetry);
      KillTimer(window, iconLayout);
      KillTimer(window, refreshHint);
      auto icon = iconData(window, *tray);
      if (tray->icon) Shell_NotifyIconW(NIM_DELETE, &icon);
      PostQuitMessage(tray->icon ? 0 : 1);
      return 0;
    }
  }
  return DefWindowProcW(window, message, wp, lp);
}
} // namespace ivoraige::tray

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
  using namespace ivoraige::tray;
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  int count = 0;
  auto argv = CommandLineToArgvW(GetCommandLineW(), &count);
  if (!argv) return 1;
  if (count == 3 && (std::wstring_view(argv[1]) == L"--probe-status" ||
                     std::wstring_view(argv[1]) == L"--probe-case")) {
    // Both the installed and standalone launchers use this metadata. No icon,
    // registration, host discovery or Node process is involved in this mode.
    std::string output;
    try {
      output = (std::wstring_view(argv[1]) == L"--probe-case"
          ? ivoraige::win::private_files::shellCaseFlags(argv[2])
          : ivoraige::observer::observe(argv[2])) + "\n";
    } catch (...) { LocalFree(argv); return 1; }
    LocalFree(argv);
    DWORD written{};
    return WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), output.data(), static_cast<DWORD>(output.size()),
                     &written, nullptr) && written == output.size() ? 0 : 1;
  }
  if (count != 7 && count != 9 && count != 10) {
    LocalFree(argv);
    MessageBoxW(nullptr, L"请通过 ivoraige 托盘启动器运行。", L"ivoraige", MB_OK | MB_ICONERROR);
    return 2;
  }
  Handle cancelled(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  if (!cancelled.value) return 1;
  Tray tray;
  tray.cancel = cancelled.value;
  tray.node = argv[1];
  tray.bridge = argv[2];
  tray.dataDir = argv[3];
  tray.desktop = argv[4];
  const std::wstring key = argv[5];
  const std::wstring mode = argv[6];
  tray.key = key;
  // Older login shortcuts carried a now-stale asset hint before the two launch options.
  const std::wstring intent = count > 7 ? argv[count - 2] : L"";
  const std::wstring host = count > 7 ? argv[count - 1] : L"default";
  LocalFree(argv);
  const bool options = mode == L"options" || mode == L"save-options" || mode == L"basic-shown";
  const bool basic = mode == L"basic";
  const bool startup = mode == L"setup-login" || mode == L"remove-login" || mode == L"check-login";
  const bool graphical = mode == L"login" || mode == L"launch" || mode == L"manual";
  if (key.size() != 64 || key.find_first_not_of(L"0123456789abcdef") != key.npos ||
      (mode != L"run" && mode != L"smoke" && !graphical && !options && !basic && !startup)) return 2;
  const auto root = ivoraige::observer::environment(L"IVORAIGE_INSTALL_ROOT");
  const auto state = ivoraige::observer::environment(L"IVORAIGE_INSTALL_STATE");
  if (!state.empty()) {
    if (!std::filesystem::path(root).is_absolute()) return 2;
    tray.launcher = (std::filesystem::path(root) / L"ivoraige.exe").wstring();
    if (!applyReceipt(tray, state) || (basic && !basicOnly(tray))) return 2;
    // Maintenance runs as the interactive user. No mutex, icon, preference
    // change, window or JavaScript process is needed for this operation.
    if (startup) {
      if (count != 7) return 2;
      tray.startup = startupLink(tray);
      if (mode == L"check-login") return loginEnabled(tray) ? 0 : 1;
      return loginLink(tray, mode == L"setup-login" ? LoginAction::enable : LoginAction::disable) ? 0 : 1;
    }
    tray.acknowledge = ivoraige::observer::environment(L"IVORAIGE_TRAY_ACK") == L"1";
    SetEnvironmentVariableW(L"IVORAIGE_TRAY_ACK", nullptr);
    if (!SetEnvironmentVariableW(L"IVORAIGE_TRAY_KEY", key.c_str()) ||
        !SetEnvironmentVariableW(L"IVORAIGE_DATA_DIR", tray.dataDir.c_str())) return 2;
  } else if (basic || startup) return 2;
  else if (mode != L"smoke") {
    // Recheck the local Web build, also required by the desktop preview.
    const auto suffix = std::wstring(L"\\tray\\bridge.mjs");
    if (tray.bridge.size() < suffix.size() ||
        tray.bridge.compare(tray.bridge.size() - suffix.size(), suffix.size(), suffix) != 0) return 2;
    const auto dist = tray.bridge.substr(0, tray.bridge.size() - suffix.size()) + L"\\dist\\";
    tray.webInstalled = webAssetsReady(dist);
    if (tray.desktop.empty()) tray.desktop = dist + L"native\\ivoraige-desktop.exe";
  }
  tray.smoke = mode == L"smoke";
  const auto lockName = L"Local\\ivoraige-tray-" + key;
  // Reading settings must never claim the single-instance tray slot.
  Handle lock(options ? OpenMutexW(SYNCHRONIZE, FALSE, lockName.c_str())
                      : CreateMutexW(nullptr, FALSE, lockName.c_str()));
  const bool duplicate = options ? lock.value != nullptr : GetLastError() == ERROR_ALREADY_EXISTS;
  if (!lock.value && (!options || GetLastError() != ERROR_FILE_NOT_FOUND)) return 1;
  const auto channel = std::filesystem::path(tray.bridge).parent_path().parent_path() / L"desktop-channel.json";
  tray.managed = tray.installId.empty()
    ? (graphical || options) && GetFileAttributesW(channel.c_str()) != INVALID_FILE_ATTRIBUTES
    : GetFileAttributesW((std::filesystem::path(root) / L"maintenance" / L"channel.json").c_str()) != INVALID_FILE_ATTRIBUTES;
  tray.minimized = readPreference(tray, L"StartMinimized");
  tray.launchHost = readPreference(tray, L"AutoHost", tray.installId.empty());
  tray.closeToTray = readPreference(tray, L"Hide");
  tray.minimizeToTray = readPreference(tray, L"Minimize");
  tray.quitDesktopOnly = hasDesktop(tray) && readPreference(tray, L"DesktopOnly");
  DWORD choice = 0, bytes = sizeof(choice);
  if (RegGetValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), L"StartupView", RRF_RT_REG_DWORD,
                   nullptr, &choice, &bytes) == ERROR_SUCCESS) {
    tray.iconOnly = choice == trayOnly;
    tray.preferBrowser = choice == preferWeb;
  }
  tray.startup = startupLink(tray);
  if (options) {
    if ((!tray.managed && tray.installId.empty()) || !basicOnly(tray) ||
        (mode != L"basic-shown" && tray.startup.empty())) return 2;
    if (mode == L"basic-shown") {
      const DWORD shown = 1;
      return RegSetKeyValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), L"BasicPromptShown",
                             REG_DWORD, &shown, sizeof(shown)) == ERROR_SUCCESS ? 0 : 1;
    }
    if (tray.installId.empty())
      tray.launcher = (channel.parent_path().parent_path().parent_path() / L"ivoraige-setup.exe").wstring();
    if (GetFileAttributesW(tray.launcher.c_str()) == INVALID_FILE_ATTRIBUTES) return 2;
    // A live tray must own writes so its next launch and menus agree.
    auto query = [&](WPARAM field = 0, LPARAM value = 0) -> DWORD_PTR {
      if (!duplicate) return preferences(tray, field, value);
      auto window = FindWindowW(L"ivoraige.Tray", (L"ivoraige-" + key).c_str());
      DWORD_PTR result = 0;
      return window && SendMessageTimeoutW(window, preferencesMessage, field, value,
        SMTO_ABORTIFHUNG | SMTO_BLOCK, 1000, &result) ? result : 0;
    };
    if (mode == L"save-options") {
      if ((intent != L"on" && intent != L"off") || (host != L"on" && host != L"off")) return 2;
      if (!query(autoHost, host == L"on") || !query(login, intent == L"on")) return 1;
    }
    const auto bits = query();
    if (!(bits & 1)) return 1;
    const char result[2] = {bits & 32 ? '1' : '0', bits & 64 ? '1' : '0'};
    DWORD written{};
    return WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), result, 2, &written, nullptr) && written == 2 ? 0 : 1;
  }
  const Menu initial = !graphical ? refresh : intent == L"--web" ? web : intent == L"--desktop" ? workbench :
      (intent == L"--tray-only" || tray.iconOnly) ? refresh : preferred(tray);
  const bool withHost = graphical && (host == L"default" ? tray.launchHost : host == L"on");
  tray.introPending = mode == L"manual" && (tray.managed || !tray.installId.empty()) &&
                      basicOnly(tray) && !tray.iconOnly &&
                      intent.empty() && host == L"default";
  if (duplicate) {
    if (tray.smoke) return 3;
    if (!tray.installId.empty()) {
      // Scalar hints only. An older tray reads from its own installation.
      DWORD_PTR ready = 0;
      const auto content = std::hash<std::wstring>{}(tray.revision);
      const auto installation = std::hash<std::wstring>{}(tray.installId);
      const auto message = basic ? installedSettings : tray.introPending ? requestIntro : installedLaunch;
      HWND existing = nullptr;
      for (unsigned i = 0; i < 60 && !existing; ++i) {
        existing = FindWindowW(L"ivoraige.Tray", (L"ivoraige-" + key).c_str());
        if (!existing) Sleep(25);
      }
      if (!existing || !SendMessageTimeoutW(existing, message, content, installation,
          SMTO_ABORTIFHUNG | SMTO_BLOCK, 3500, &ready) || !ready) return 1;
      if (basic) {
        const auto deadline = GetTickCount64() + settingsTimeout;
        while (ready == basicPending && GetTickCount64() < deadline) {
          Sleep(50);
          if (!SendMessageTimeoutW(existing, settingsStatus, content, installation,
              SMTO_ABORTIFHUNG | SMTO_BLOCK, 500, &ready)) return 1;
        }
        if (ready != basicReady) return 1;
      }
      registered(tray);
      // Only the resident decides whether a manual launch needs an introduction.
      tray.introPending = false;
    }
    if (initial != refresh) callBridge(tray, initial == web ? L"web" : L"workbench");
    else if (withHost) callBridge(tray, L"start");
    if (tray.introPending) {
      const auto existing = FindWindowW(L"ivoraige.Tray", (L"ivoraige-" + key).c_str());
      if (existing) PostMessageW(existing, requestIntro, 0, 0);
    }
    return 0;
  }
  Handle hideFlag(CreateEventW(nullptr, TRUE, tray.closeToTray, eventName(tray, L"hide").c_str()));
  Handle minimizeFlag(CreateEventW(nullptr, TRUE, tray.minimizeToTray, eventName(tray, L"minimize").c_str()));
  tray.hideEvent = hideFlag.value;
  tray.minimizeEvent = minimizeFlag.value;
  const auto changedName = L"Local\\ivoraige-tray-changed-" + key;
  Handle changed(CreateEventW(nullptr, FALSE, FALSE, changedName.c_str()));
  tray.changed = changed.value;
  ReceiptWatch watch;
  if (!tray.installId.empty()) {
    if (!watch.start(tray) || (basic && !basicOnly(tray))) return 1;
    tray.introPending = mode == L"manual" && basicOnly(tray) && !tray.iconOnly &&
                        intent.empty() && host == L"default";
    tray.quitDesktopOnly = hasDesktop(tray) && readPreference(tray, L"DesktopOnly");
  }
  notification::GraphicsRuntime graphics;
  if (!graphics.token) return 1;
  notification::Icon artwork;
  tray.artwork = &artwork;
  tray.taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  const auto className = L"ivoraige.Tray";
  WNDCLASSW windowClass{};
  windowClass.lpfnWndProc = windowProc;
  windowClass.hInstance = instance;
  windowClass.lpszClassName = className;
  if (!RegisterClassW(&windowClass)) return 1;
  // Invisible top-level window receives Explorer's restart broadcast; no renderer.
  const auto window = CreateWindowExW(WS_EX_TOOLWINDOW, className, (L"ivoraige-" + key).c_str(), WS_POPUP,
                                     0, 0, 0, 0, nullptr, nullptr, instance, &tray);
  if (!window) return 1;
  if (basic) {
    if (!openBasic(window, tray, false) || !SetTimer(window, settingsTimer, 50, nullptr)) {
      DestroyWindow(window);
      return 1;
    }
    tray.settingsDeadline = GetTickCount64() + settingsTimeout;
  }
  installIcon(window, tray);
  if (IsWindow(window) && !tray.smoke) {
    if (tray.managed) configureUpdates(tray);
    // A legacy base may lack assets that the active signed release supplies.
    const auto view = graphical && intent.empty() && !tray.iconOnly ? preferred(tray) : initial;
    Menu action = view == refresh && withHost ? start : view;
    if (action == workbench && tray.minimized) action = minimizedView;
    if (tray.managed) {
      // Allow Explorer to paint first. A scheduled activation is the only
      // reason to defer a requested view/owner until a verified switch.
      SetTimer(window, updateTimer, tray.installId.empty() ? 3000 : 30000, nullptr);
      if (tray.installId.empty() && tray.scheduled) {
        SetLastError(ERROR_SUCCESS);
        Handle live(OpenEventW(SYNCHRONIZE, FALSE, eventName(tray, L"workbench").c_str()));
        if (!live.value && GetLastError() == ERROR_FILE_NOT_FOUND) {
          tray.initial = action;
          tray.activating = true;
          tray.status = L"正在准备已下载的版本…";
          updateRequest(window, tray, updateBoot);
          tray.activating = tray.updating;
        }
      }
    }
    if (!tray.activating) begin(window, tray, action);
  }
  MSG message{};
  // There is no idle timer. A hint carries no commands or data. Coalesce
  // bursts and sample the authenticated publication on the worker.
  bool failed = false;
  for (;;) {
    HANDLE handles[3]{};
    DWORD countHandles = 0;
    if (tray.receiptChanged) handles[countHandles++] = tray.receiptChanged;
    if (tray.owner) handles[countHandles++] = tray.owner.get();
    if (tray.changed && !tray.dirty) handles[countHandles++] = tray.changed;
    const auto signalled = MsgWaitForMultipleObjectsEx(countHandles, handles, INFINITE,
                                                        QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    if (signalled == WAIT_FAILED) { failed = true; break; }
    if (signalled < WAIT_OBJECT_0 + countHandles && IsWindow(window) && !tray.smoke) {
      if (handles[signalled - WAIT_OBJECT_0] == tray.receiptChanged) {
        synchronize(window, tray, true);
      } else if (tray.owner && handles[signalled - WAIT_OBJECT_0] == tray.owner.get()) {
        // A process death can invalidate the last projection without a hint.
        // It does not confirm shutdown or authorize an automatic restart.
        tray.owner.reset();
        tray.generation.clear();
        tray.summary.clear();
        tray.canStop = tray.canOpen = tray.canStart = tray.canCheckStart = false;
        tray.mark = notification::Mark::active;
        tray.mcp = -1;
        tray.status = L"原进程已结束，正在核实宿主状态";
        updateIcon(window, tray);
        scheduleRefresh(window, tray);
      } else scheduleRefresh(window, tray);
    }
    while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
      if (message.message == WM_QUIT) break;
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
    if (message.message == WM_QUIT) break;
  }
  SetEvent(tray.cancel);
  if (tray.mailbox->worker.joinable()) tray.mailbox->worker.join();
  return failed ? 1 : static_cast<int>(message.wParam);
}
