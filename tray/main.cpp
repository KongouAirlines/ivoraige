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

#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <type_traits>
#include <utility>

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
constexpr UINT_PTR updateTimer = 100;
enum Menu : UINT { refresh = 1, start, workbench, settings, stop, quit, mcpOn, mcpOff, web, webSettings,
                   exitAll = 11, preferWeb, trayOnly, autoHost, login, hide, minimize, desktopOnly,
                   preferDesktop, startMinimized, minimizedView, basicSettings,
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
  Menu initial = refresh;
  bool scheduled = false, activating = false;
  bool introPending = false;
  std::shared_ptr<Handle> basicProcess;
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

std::string callBridge(const Tray& config, const wchar_t* action) {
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
  const auto target = config.retired.empty() ? config.generation :
    std::wstring(config.retired.begin(), config.retired.end());
  std::wstring command = quote(config.node) + L" " + quote(config.bridge) + L" " + quote(action) +
    L" " + quote(config.dataDir) + L" " + quote(config.desktop) + L" " + quote(target);
  if (!CreateProcessW(config.node.c_str(), command.data(), nullptr, nullptr, TRUE,
                      CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
                      nullptr, nullptr, &startup.StartupInfo, &process)) return {};
  Handle child(process.hProcess), thread(process.hThread);
  writer.close();
  // Bridge writes one small line at exit; wait first, then peek to avoid blocking
  // if a broken/mismatched bridge left another writer open. Never kill an Owner.
  const DWORD timeout = !wcscmp(action, L"boot") ? 180'000 :
      wcsncmp(action, L"update-", 7) == 0 ? 150'000 : 40'000;
  if (WaitForSingleObject(child.value, timeout) != WAIT_OBJECT_0) return {};
  DWORD code = 0, available = 0, read = 0;
  char output[128];
  if (!GetExitCodeProcess(child.value, &code) || code != 0 ||
      !PeekNamedPipe(reader.value, nullptr, 0, nullptr, &available, nullptr) ||
      !available || available >= sizeof(output) ||
      !ReadFile(reader.value, output, available, &read, nullptr) || read != available ||
      output[read - 1] != '\n') return {};
  if (read >= 2 && output[read - 2] == '\r') --read;
  return std::string(output, read - 1);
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
  if (!tray.summary.empty()) tip += L"\n" + tray.summary;
  if (*service) tip += std::wstring(L"\n") + service;
  if (!tray.checked.empty()) tip += L"\n更新于 " + tray.checked;
  StringCchCopyW(icon.szTip, ARRAYSIZE(icon.szTip), tip.c_str());
  return icon;
}

void installIcon(HWND window, Tray& tray) {
  auto icon = iconData(window, tray);
  // TaskbarCreated may be repeated or arrive while the old entry is still live.
  // Explorer can keep the registration tip as the accessible name even
  // after an update. Don't leave stale counts or a previous state there.
  auto registration = icon;
  StringCchCopyW(registration.szTip, ARRAYSIZE(registration.szTip), L"ivoraige");
  const bool added = registration.hIcon && Shell_NotifyIconW(NIM_ADD, &registration);
  tray.icon = icon.hIcon && (Shell_NotifyIconW(NIM_MODIFY, &icon) || added);
  if (tray.icon) {
    icon.uVersion = NOTIFYICON_VERSION_4;
    Shell_NotifyIconW(NIM_SETVERSION, &icon);
    tray.retries = 0;
    KillTimer(window, iconRetry);
    if (tray.smoke) DestroyWindow(window);
    else SetTimer(window, iconLayout, 500, nullptr);
  } else if (tray.smoke) {
    if (tray.retries++ >= 10 || !SetTimer(window, iconRetry, 1000, nullptr)) DestroyWindow(window);
  } else {
    // Explorer may take longer than ten seconds. Keep the recovery path alive.
    SetTimer(window, iconRetry, tray.retries++ < 10 ? 1000 : 15000, nullptr);
  }
}

void updateIcon(HWND window, Tray& tray) {
  if (!tray.icon) return;
  auto icon = iconData(window, tray);
  if (!Shell_NotifyIconW(NIM_MODIFY, &icon)) installIcon(window, tray);
}

bool webAssetsReady(const std::filesystem::path& dist) {
  for (const wchar_t* name : {L"index.html", L"app.js", L"app.css"}) {
    WIN32_FILE_ATTRIBUTE_DATA file{};
    if (!GetFileAttributesExW((dist / L"web" / name).c_str(), GetFileExInfoStandard, &file) ||
        (file.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
        (!file.nFileSizeHigh && !file.nFileSizeLow)) return false;
  }
  return true;
}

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
    else ResetEvent(event);
  }
  return true;
}

std::wstring startupLink(const Tray& tray) {
  wchar_t path[MAX_PATH]{};
  if (FAILED(SHGetFolderPathW(nullptr, CSIDL_STARTUP, nullptr, SHGFP_TYPE_CURRENT, path))) return {};
  return std::wstring(path) + L"\\ivoraige-" + tray.key + L".lnk";
}

bool loginToggle(const Tray& tray) {
  if (tray.startup.empty()) return false;
  if (GetFileAttributesW(tray.startup.c_str()) != INVALID_FILE_ATTRIBUTES)
    return DeleteFileW(tray.startup.c_str()) != FALSE;
  const auto init = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  if (FAILED(init)) return false;
  wchar_t binary[32768]{};
  const auto length = GetModuleFileNameW(nullptr, binary, ARRAYSIZE(binary));
  IShellLinkW* link = nullptr;
  bool saved = false;
  if (length && length < ARRAYSIZE(binary) &&
      SUCCEEDED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&link)))) {
    // Use the console-free native entry; never persist a one-shot CLI override.
    const auto args = !tray.launcher.empty() ? L"--login" : quote(tray.node) + L" " + quote(tray.bridge) + L" " + quote(tray.dataDir) +
        L" " + quote(tray.desktop) + L" " + tray.key + L" login \"\" default";
    IPersistFile* file = nullptr;
    if (SUCCEEDED(link->SetPath(tray.launcher.empty() ? binary : tray.launcher.c_str())) && SUCCEEDED(link->SetArguments(args.c_str())) &&
        SUCCEEDED(link->QueryInterface(IID_PPV_ARGS(&file)))) {
      saved = SUCCEEDED(file->Save(tray.startup.c_str(), TRUE));
      file->Release();
    }
    link->Release();
  }
  CoUninitialize();
  return saved;
}

Menu preferred(const Tray& tray, bool config = false) {
  if (hasDesktop(tray) && !(tray.webInstalled && tray.preferBrowser)) return config ? settings : workbench;
  return tray.webInstalled ? (config ? webSettings : web) : refresh;
}

bool loginEnabled(const Tray& tray) {
  return !tray.startup.empty() && GetFileAttributesW(tray.startup.c_str()) != INVALID_FILE_ATTRIBUTES;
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
      case login: ok = enabled == loginEnabled(tray) || loginToggle(tray); break;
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
  char bits[42]{};
  DWORD count{};
  if (!ReadFile(input.value, bits, sizeof(bits), &count, nullptr) ||
      (count != 5 && count != 6 && count != 41) ||
      std::string_view(bits, 4).find_first_not_of("01") != std::string_view::npos) return;
  tray.download = bits[0] == '1';
  tray.next = bits[1] == '1';
  tray.reminders = bits[2] == '1';
  tray.notifications = bits[3] == '1';
  tray.scheduled = false;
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
  if (GetFileAttributesW((target / L"installation.json").c_str()) != INVALID_FILE_ATTRIBUTES)
    tray.launcher = (target / L"ivoraige-setup.exe").wstring();
  try {
    wchar_t profile[32768];
    const auto length = GetEnvironmentVariableW(L"LOCALAPPDATA", profile, ARRAYSIZE(profile));
    if (!length || length >= ARRAYSIZE(profile)) return;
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

void updateResult(HWND window, Tray& tray, const Completion& result) {
  tray.updating = false;
  std::istringstream input(result.output);
  std::string version;
  input >> tray.phase >> version >> tray.download >> tray.next >> tray.reminders >> tray.notifications;
  if (!input || version.size() > 26 || version.find_first_not_of("0123456789.-") != version.npos) {
    tray.phase = "failed";
    version = "-";
  }
  tray.version = version == "-" ? L"" : std::wstring(version.begin(), version.end());
  if (tray.phase == "pending") tray.updateText = L"下次完整启动时安装 " + tray.version;
  else if (tray.phase == "ready") tray.updateText = L"已下载 " + tray.version + L" · 安排安装";
  else if (tray.phase == "available") tray.updateText = L"发现新版 " + tray.version + L" · 下载";
  else if (tray.phase == "current") tray.updateText = L"已是最新版本";
  else if (tray.phase == "failed") tray.updateText = L"更新未完成，请检查来源或重试";
  else if (tray.phase == "busy") tray.updateText = L"更新操作进行中";
  else tray.updateText.clear();
  if (tray.notifications && tray.reminders && tray.notified != tray.updateText &&
      (tray.phase == "ready" || tray.phase == "available")) {
    auto icon = iconData(window, tray);
    icon.uFlags = NIF_INFO;
    icon.dwInfoFlags = NIIF_INFO | NIIF_RESPECT_QUIET_TIME;
    StringCchCopyW(icon.szInfoTitle, ARRAYSIZE(icon.szInfoTitle), L"ivoraige");
    StringCchCopyW(icon.szInfo, ARRAYSIZE(icon.szInfo), tray.updateText.c_str());
    if (Shell_NotifyIconW(NIM_MODIFY, &icon)) tray.notified = tray.updateText;
  }
  if (result.action == checkUpdates || result.action == installDesktop || result.action == installWeb ||
      result.action == applyUpdate || result.action == fetchUpdate)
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
      if (!loginToggle(tray)) MessageBoxW(window, L"无法更改登录启动项。", L"ivoraige", MB_OK | MB_ICONWARNING);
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

void complete(HWND window, Tray& tray, const Completion& result) {
  tray.mailbox->worker.join();
  tray.busy = tray.refreshing = false;
  if (tray.closePending) { DestroyWindow(window); return; }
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
  if (state == "desktop-closed") {
    if (tray.activeTasks) tray.mark = Mark::active;
    tray.status = L"桌面已关闭";
  }
  else if (state == "window-cancelled") tray.status = L"已取消关闭";
  else if (state == "window-busy") tray.status = L"窗口未关闭，已保留后台";
  else if (state == "no-web") tray.status = L"Web 工作台不可用";
  else if (state == "opening-web") tray.status = L"已请求打开浏览器";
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

BOOL CALLBACK restoreBasic(HWND window, LPARAM target) {
  DWORD pid = 0;
  GetWindowThreadProcessId(window, &pid);
  if (static_cast<LPARAM>(pid) != target || !IsWindowVisible(window) || GetWindow(window, GW_OWNER)) return TRUE;
  if (IsIconic(window)) ShowWindowAsync(window, SW_RESTORE);
  SetForegroundWindow(window);
  return FALSE;
}

// Only a user opening a managed installation can offer the introduction.
// Explorer restarts and periodic status reads never request a new window.
void openBasic(HWND window, Tray& tray, bool first) {
  if (tray.launcher.empty() || tray.webInstalled || tray.closePending || tray.activating) return;
  if (first && (tray.iconOnly || readPreference(tray, L"BasicPromptShown"))) return;
  if (tray.basicProcess && WaitForSingleObject(tray.basicProcess->value, 0) == WAIT_TIMEOUT) {
    if (!first) EnumWindows(restoreBasic, static_cast<LPARAM>(GetProcessId(tray.basicProcess->value)));
    return;
  }
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION process{};
  auto command = quote(tray.launcher) + (first ? L" --basic-settings --first" : L" --basic-settings");
  if (!CreateProcessW(tray.launcher.c_str(), command.data(), nullptr, nullptr, FALSE,
                      CREATE_NO_WINDOW, nullptr, nullptr, &startup, &process)) {
    tray.status = L"无法打开基础设置，请从托盘菜单重试";
    updateIcon(window, tray);
    return;
  }
  Handle thread(process.hThread);
  tray.basicProcess = std::make_shared<Handle>(process.hProcess);
}

void offerBasic(HWND window, Tray& tray) {
  if (!tray.introPending || !tray.icon || tray.busy || tray.activating || tray.inMenu) return;
  tray.introPending = false;
  openBasic(window, tray, true);
}

void showMenu(HWND window, Tray& tray, WPARAM position) {
  if (tray.inMenu) return;
  auto menu = CreatePopupMenu();
  if (!menu) return;
  tray.inMenu = true;
  const auto displayed = tray.generation;
  const UINT enabled = tray.busy || tray.activating ? MF_GRAYED : MF_ENABLED;
  const auto view = preferred(tray);
  std::wstring title = tray.busy ? (tray.refreshing ? L"正在刷新…" : L"正在处理…") : tray.status;
  if (!tray.busy && !tray.checked.empty()) title += L"  " + tray.checked;
  AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, title.c_str());
  if (!tray.summary.empty()) AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, tray.summary.c_str());
  AppendMenuW(menu, MF_STRING | enabled, refresh, L"刷新状态");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  if (!tray.webInstalled && !tray.launcher.empty())
    AppendMenuW(menu, MF_STRING | (tray.activating ? MF_GRAYED : MF_ENABLED), basicSettings, L"基础设置…");
  if (view != refresh) {
    const UINT open = tray.canOpen ? enabled : MF_GRAYED;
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
  if (tray.managed && !tray.webInstalled) {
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
    AppendMenuW(updates, MF_STRING, checkUpdates, L"检查更新");
    AppendMenuW(updates, MF_SEPARATOR, 0, nullptr);
    option(updates, autoDownload, L"自动下载", tray.download);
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
  if (tray.managed && selected >= checkUpdates && selected <= installDesktop)
    updateRequest(window, tray, static_cast<Menu>(selected));
  else if (selected == basicSettings) openBasic(window, tray, false);
  else if (selected == quit) quitTray(window, tray);
  else if ((selected >= refresh && selected < stop) || selected == web || selected == webSettings ||
           (selected >= preferWeb && selected <= startMinimized)) begin(window, tray, static_cast<Menu>(selected));
  else if (displayed == tray.generation && (selected == stop || selected == exitAll || selected == action))
    begin(window, tray, static_cast<Menu>(selected));
  tray.inMenu = false;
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
    tray->icon = false;
    tray->retries = 0;
    installIcon(window, *tray);
    return 0;
  }
  if (message == preferencesMessage) return preferences(*tray, wp, lp);
  switch (message) {
    case requestIntro:
      tray->introPending = true;
      offerBasic(window, *tray);
      return 0;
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
          if (tray->download || tray->reminders) updateRequest(window, *tray, updateTick);
        }
        return 0;
      }
      if (wp == iconLayout) {
        KillTimer(window, iconLayout);
        updateIcon(window, *tray);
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
      signalWindow(*tray, L"reveal");
      KillTimer(window, updateTimer);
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
    // Only the standalone source launcher needs this metadata. No icon,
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
  const bool graphical = mode == L"login" || mode == L"launch" || mode == L"manual";
  if (key.size() != 64 || key.find_first_not_of(L"0123456789abcdef") != key.npos ||
      (mode != L"run" && mode != L"smoke" && !graphical && !options)) return 2;
  if (mode != L"smoke") {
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
  tray.managed = (graphical || options) && GetFileAttributesW(channel.c_str()) != INVALID_FILE_ATTRIBUTES;
  tray.minimized = readPreference(tray, L"StartMinimized");
  tray.launchHost = readPreference(tray, L"AutoHost", true);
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
    if (!tray.managed || tray.webInstalled || (mode != L"basic-shown" && tray.startup.empty())) return 2;
    if (mode == L"basic-shown") {
      const DWORD shown = 1;
      return RegSetKeyValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), L"BasicPromptShown",
                             REG_DWORD, &shown, sizeof(shown)) == ERROR_SUCCESS ? 0 : 1;
    }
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
  tray.introPending = mode == L"manual" && tray.managed && !tray.webInstalled && !tray.iconOnly &&
                      intent.empty() && host == L"default";
  if (duplicate) {
    if (tray.smoke) return 3;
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
      SetTimer(window, updateTimer, 3000, nullptr);
      if (tray.scheduled) {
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
    HANDLE handles[2]{};
    DWORD countHandles = 0;
    if (tray.owner) handles[countHandles++] = tray.owner.get();
    if (tray.changed && !tray.dirty) handles[countHandles++] = tray.changed;
    const auto signalled = MsgWaitForMultipleObjectsEx(countHandles, handles, INFINITE,
                                                        QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    if (signalled == WAIT_FAILED) { failed = true; break; }
    if (signalled < WAIT_OBJECT_0 + countHandles && IsWindow(window) && !tray.smoke) {
      if (tray.owner && handles[signalled - WAIT_OBJECT_0] == tray.owner.get()) {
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
      }
      scheduleRefresh(window, tray);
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
