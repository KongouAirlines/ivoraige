#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <strsafe.h>
#include <shlobj.h>
#include <sstream>
#include <windowsx.h>
#include "icon.h"
#pragma comment(lib, "Advapi32.lib")
#pragma comment(lib, "Ole32.lib")
#pragma comment(lib, "Uuid.lib")

#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <utility>

namespace {
constexpr UINT trayMessage = WM_APP + 1;
constexpr UINT preferencesMessage = WM_APP + 7;
constexpr UINT actionDone = WM_APP + 2;
constexpr UINT_PTR iconRetry = 1;
enum Menu : UINT { refresh = 1, start, workbench, settings, stop, quit, web, webSettings,
  enableMcp, disableMcp, exitAll, preferWeb, trayOnly, autoHost, login, hide, minimize, desktopOnly,
  preferDesktop };
constexpr UINT_PTR delayedStatus = 2;
constexpr UINT_PTR refreshHint = 4;
constexpr UINT_PTR iconLayout = 5;

struct Completion {
  Menu action;
  std::string output;
};

struct Mailbox {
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
  std::wstring node, bridge, dataDir, desktop;
  std::wstring generation, key, startup, summary;
  bool webInstalled = false, preferBrowser = false, iconOnly = false, launchHost = true;
  bool closeToTray = false, minimizeToTray = false, quitDesktopOnly = false;
  bool absent = false;
  int mcp = -1;
  notification::Icon* artwork = nullptr; // UI thread only
  Handle* owner = nullptr;
  notification::Mark mark = notification::Mark::idle;
  std::wstring checked;
  bool refreshing = false;
  bool canOpen = false;
  bool dirty = false;
  HANDLE changed = nullptr;
  std::optional<Menu> deferred;
  HANDLE hideEvent = nullptr, minimizeEvent = nullptr;
  const wchar_t* status = L"尚未查询";
  std::shared_ptr<Mailbox> mailbox = std::make_shared<Mailbox>();
  UINT taskbarCreated = 0;
  unsigned retries = 0, openingChecks = 0;
  ULONGLONG checkedAt = 0;
  bool icon = false;
  bool busy = false;
  bool inMenu = false;
  bool canStop = false;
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
  // Only these two child handles are inheritable. Other handles (including the
  // tray mutex and read end) are never inherited.
  SECURITY_ATTRIBUTES inheritable{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
  Handle reader, writer;
  if (!CreatePipe(&reader.value, &writer.value, &inheritable, 0) ||
      !SetHandleInformation(reader.value, HANDLE_FLAG_INHERIT, 0)) return {};
  Handle nul(CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                         &inheritable, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (nul.value == INVALID_HANDLE_VALUE) return {};
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = startup.hStdError = nul.value;
  startup.hStdOutput = writer.value;
  PROCESS_INFORMATION process{};
  std::wstring command = quote(config.node) + L" " + quote(config.bridge) + L" " + quote(action) +
    L" " + quote(config.dataDir) + L" " + quote(config.desktop) + L" " + quote(config.generation);
  if (!CreateProcessW(config.node.c_str(), command.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW,
                      nullptr, nullptr, &startup, &process)) return {};
  Handle child(process.hProcess), thread(process.hThread);
  writer.close();
  // Bridge writes one small line at exit; wait first, then peek to avoid blocking
  // if a broken/mismatched bridge left another writer open. Never kill an Owner.
  if (WaitForSingleObject(child.value, 40'000) != WAIT_OBJECT_0) return {};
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
  tray.icon = icon.hIcon && (Shell_NotifyIconW(NIM_ADD, &icon) || Shell_NotifyIconW(NIM_MODIFY, &icon));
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

bool hasDesktop(const Tray& tray) {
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

bool releaseWindows(const Tray& tray) {
  // Only the desktop holds its activation event for the lifetime of its UI.
  // Never stop the owner if a window refuses, is still starting or is hung.
  const auto name = eventName(tray, L"workbench");
  for (unsigned attempt = 0; attempt < 300; ++attempt) {
    {
      Handle live(OpenEventW(SYNCHRONIZE, FALSE, name.c_str()));
      if (!live.value) return GetLastError() == ERROR_FILE_NOT_FOUND;
    }
    if (!attempt && !signalWindow(tray, L"release")) return false;
    Sleep(100);
  }
  return false;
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
    const auto args = quote(tray.node) + L" " + quote(tray.bridge) + L" " + quote(tray.dataDir) +
        L" " + quote(tray.desktop) + L" " + tray.key + L" login " +
        (tray.webInstalled ? L"web" : L"none") + L" \"\" default";
    IPersistFile* file = nullptr;
    if (SUCCEEDED(link->SetPath(binary)) && SUCCEEDED(link->SetArguments(args.c_str())) &&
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
    if (tray.inMenu || tray.deferred || (value != 0 && value != 1)) return 0;
    if ((field == hide || field == minimize || field == desktopOnly) && !desktop) return 0;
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
      case desktopOnly: ok = enabled == tray.quitDesktopOnly || toggle(nullptr, tray, L"DesktopOnly", tray.quitDesktopOnly); break;
      default: return 0;
    }
    if (!ok) return 0;
  }
  const auto view = preferred(tray);
  return 1 | (desktop << 1) | (tray.webInstalled << 2) | ((tray.iconOnly || view == refresh) << 3)
    | ((view == web) << 4) | (tray.launchHost << 5) | (loginEnabled(tray) << 6)
    | (tray.closeToTray << 7) | (tray.minimizeToTray << 8) | (tray.quitDesktopOnly << 9);
}

int preferenceClient(const std::wstring& key, const std::wstring& name, const std::wstring& value) {
  if (key.size() != 64 || key.find_first_not_of(L"0123456789abcdef") != key.npos) return 2;
  const auto target = FindWindowW(L"ivoraige.Tray", (L"ivoraige-" + key).c_str());
  if (!target) return 0;
  const UINT field = name == L"read" ? 0u : name == L"web" ? preferWeb : name == L"desktop" ? preferDesktop :
    name == L"tray" ? trayOnly : name == L"login" ? login : name == L"autoHost" ? autoHost :
    name == L"hide" ? hide : name == L"minimize" ? minimize : name == L"desktopOnly" ? desktopOnly : UINT_MAX;
  if (field == UINT_MAX || (value != L"1" && value != L"0")) return 2;
  DWORD_PTR bits = 0;
  if (!SendMessageTimeoutW(target, preferencesMessage, field, value == L"1",
                           SMTO_ABORTIFHUNG | SMTO_BLOCK, 2000, &bits) || !bits) return 3;
  const auto output = std::to_string(bits);
  DWORD written = 0;
  return WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), output.data(), static_cast<DWORD>(output.size()),
                   &written, nullptr) ? 0 : 4;
}

// Desktop-only exit never targets the host. An initial read can discover
// a generation between menu selection and dispatch without invalidating it.
bool localAction(const Tray& tray, UINT action) {
  return action == quit || action > exitAll || (action == exitAll && tray.quitDesktopOnly);
}

void begin(HWND window, Tray& tray, Menu action) {
  if (tray.busy) {
    if (tray.refreshing && action != refresh && !tray.deferred) tray.deferred = action;
    return;
  }
  if ((action == start && !tray.absent && tray.checkedAt) ||
      (action == enableMcp && tray.mcp != 0) || (action == disableMcp && tray.mcp != 1)) return;
  if (action <= exitAll) KillTimer(window, delayedStatus);
  const wchar_t* command = nullptr;
  if (action == trayOnly || action == preferWeb || action == preferDesktop) {
    if (!setStartupView(tray, action))
      MessageBoxW(window, L"无法保存启动选项。", L"ivoraige", MB_OK | MB_ICONWARNING);
    return;
  }
  switch (action) {
    case refresh: command = L"summary"; break;
    case start: command = L"start"; break;
    case settings: command = L"settings"; break;
    case workbench: command = L"workbench"; break;
    case web: command = L"web"; break;
    case webSettings: command = L"web-settings"; break;
    case enableMcp: command = L"mcp-on"; break;
    case disableMcp: command = L"mcp-off"; break;
    case autoHost: toggle(window, tray, L"AutoHost", tray.launchHost); return;
    case desktopOnly: toggle(window, tray, L"DesktopOnly", tray.quitDesktopOnly); return;
    case hide: toggle(window, tray, L"Hide", tray.closeToTray, tray.hideEvent); return;
    case minimize: toggle(window, tray, L"Minimize", tray.minimizeToTray, tray.minimizeEvent); return;
    case login:
      if (!loginToggle(tray)) MessageBoxW(window, L"无法更改登录启动项。", L"ivoraige", MB_OK | MB_ICONWARNING);
      return;
    case quit:
      signalWindow(tray, L"reveal");
      DestroyWindow(window);
      return;
    case stop:
    case exitAll:
      if (!tray.canStop && !(action == exitAll && (tray.absent || tray.quitDesktopOnly))) return;
      tray.inMenu = true;
      {
        const int confirmed = MessageBoxW(window, (std::wstring(action == exitAll && tray.quitDesktopOnly
          ? L"关闭本应用的桌面窗口？托盘和后台继续运行。"
          : action == exitAll
            ? L"关闭桌面窗口、停止当前后台并退出托盘？运行中的任务及其他入口将受影响。"
            : L"停止当前后台？将先关闭桌面窗口，正在运行的任务和其他入口将受影响。托盘保留。")
          + L"\n\n" + tray.summary + L"\n" + tray.dataDir).c_str(),
          L"ivoraige", MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING);
        tray.inMenu = false;
        if (confirmed != IDYES) return;
      }
      command = L"stop";
      break;
  }
  if (!command) return;
  tray.busy = true;
  tray.refreshing = action == refresh;
  if (tray.refreshing) {
    // Consume hints that arrived during the debounce window, before taking the snapshot.
    if (tray.changed) ResetEvent(tray.changed);
    tray.dirty = false;
    KillTimer(window, refreshHint);
  } else updateIcon(window, tray);
  try {
    std::thread([window, config = tray, command, action] {
      Completion result{action, {}};
      try {
        if (action == exitAll || action == stop) {
          if (!releaseWindows(config)) result.output = "window-busy";
          else if (action == exitAll && config.quitDesktopOnly) result.output = "desktop-closed";
          else if (config.absent) result.output = callBridge(config, L"summary");
          else result.output = callBridge(config, command);
        } else result.output = callBridge(config, command);
      } catch (...) {}
      {
        const std::lock_guard guard(config.mailbox->mutex);
        config.mailbox->result.emplace(std::move(result));
      }
      PostMessageW(window, actionDone, 0, 0);
    }).detach();
  } catch (...) {
    tray.busy = tray.refreshing = false;
    tray.mark = notification::Mark::warning;
    tray.status = L"无法提交操作";
    updateIcon(window, tray);
  }
}

void complete(HWND window, Tray& tray, const Completion& result) {
  tray.busy = tray.refreshing = false;
  const auto previous = tray.generation;
  std::istringstream input(result.output);
  std::string state, gen;
  int flag = -1, running = -1, queued = -1;
  DWORD pid = 0;
  input >> state >> gen >> flag >> running >> queued >> pid;
  tray.generation.assign(gen.begin(), gen.end());
  const bool ready = state == "ready" || state == "mcp-failed";
  tray.canStop = gen.size() == 36 && (ready || state == "limited" || state == "failed");
  tray.absent = state == "absent" || state == "released";
  tray.canOpen = tray.absent || ready || state == "limited" || state == "desktop-closed" || state == "window-busy";
  tray.mcp = ready && tray.canStop ? flag : -1;
  tray.owner->close();
  if (ready && pid) tray.owner->value = OpenProcess(SYNCHRONIZE, FALSE, pid);
  tray.summary.clear();
  const bool active = running > 0 || queued > 0;
  tray.mark = notification::Mark::warning;
  if (tray.absent || state == "desktop-closed") tray.mark = notification::Mark::idle;
  if (state == "starting" || state == "pending-start" || state == "draining" || state == "stopping" ||
      state == "opening" || state == "opening-web" || state == "temporary") tray.mark = notification::Mark::active;
  if (ready || state == "limited") {
    tray.status = L"后台可用 · 任务状态未知";
    if (running >= 0 && queued >= 0) {
      tray.status = active ? L"正在处理任务" : L"后台空闲";
      tray.summary = L"运行中 " + std::to_wstring(running) + L" · 排队 " + std::to_wstring(queued);
      tray.mark = active || tray.mcp == -3 ? notification::Mark::active : notification::Mark::idle;
    }
    if (state == "mcp-failed") {
      tray.status = L"HTTP MCP 未按预期切换";
      tray.mark = notification::Mark::warning;
    }
  }
  else if (state == "absent") tray.status = L"无常驻后台";
  else if (state == "temporary") tray.status = L"临时 CLI 正在使用此数据目录";
  else if (state == "starting" || state == "pending-start") tray.status = L"启动中或尚未确认";
  else if (state == "start-failed") tray.status = L"启动失败，请查看终端";
  else if (state == "draining" || state == "stopping" || state == "pending-stop") tray.status = L"停止中或尚未确认";
  else if (state == "blocked") tray.status = L"停止受阻，请检查本机后台";
  else if (state == "window-busy") tray.status = L"桌面窗口尚未关闭，已保留后台";
  else if (state == "desktop-closed") tray.status = L"桌面已关闭";
  else if (state == "failed") tray.status = L"后台报告故障";
  else if (state == "released") tray.status = L"后台登记已释放";
  else if (state == "changed") tray.status = L"后台已变更，请刷新状态";
  else if (state == "no-desktop" || state == "no-web") tray.status = L"所选界面不可用";
  else if (state == "opening" || state == "opening-web") tray.status = L"已请求打开界面";
  else tray.status = L"状态未知，请刷新";
  SYSTEMTIME local{};
  GetLocalTime(&local);
  wchar_t stamp[16]{};
  StringCchPrintfW(stamp, ARRAYSIZE(stamp), L"%02u:%02u:%02u", local.wHour, local.wMinute, local.wSecond);
  tray.checked = stamp;
  if (result.action == exitAll && tray.absent) { DestroyWindow(window); return; }
  updateIcon(window, tray);
  if (state == "opening" || state == "opening-web") tray.openingChecks = 3;
  else if (state == "ready" || result.action != refresh) tray.openingChecks = 0;
  else if (tray.openingChecks) --tray.openingChecks;
  tray.checkedAt = GetTickCount64();
  if (tray.openingChecks || state == "desktop-closed" || state == "window-busy" || state == "changed" ||
      (result.action == start && state == "ready"))
    SetTimer(window, delayedStatus, 1200, nullptr);
  if ((result.action == stop || result.action == exitAll) && !tray.absent && state != "desktop-closed")
    MessageBoxW(window, tray.status, L"ivoraige", MB_OK | MB_ICONINFORMATION);
  if (tray.deferred) {
    const auto action = *tray.deferred;
    tray.deferred.reset();
    if (previous == tray.generation || localAction(tray, action)) begin(window, tray, action);
  }
}

void showMenu(HWND window, Tray& tray, WPARAM position) {
  if (tray.inMenu || tray.deferred) return;
  auto menu = CreatePopupMenu();
  if (!menu) return;
  tray.inMenu = true;
  const auto generation = tray.generation;
  const UINT enabled = (tray.busy && !tray.refreshing) || tray.deferred ? MF_GRAYED : MF_ENABLED;
  const UINT open = tray.canOpen ? enabled : MF_GRAYED;
  const auto view = preferred(tray);
  std::wstring heading = tray.busy && !tray.refreshing ? L"正在处理…" : tray.status;
  if (tray.refreshing) heading += L" · 刷新中";
  else if (!tray.checked.empty()) heading += L"  " + tray.checked;
  AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, heading.c_str());
  if (!tray.summary.empty()) AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, tray.summary.c_str());
  AppendMenuW(menu, MF_STRING | (tray.busy ? MF_GRAYED : MF_ENABLED), refresh, L"刷新状态");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  if (view != refresh) {
    AppendMenuW(menu, MF_STRING | open, view, L"打开工作台");
    AppendMenuW(menu, MF_STRING | open, preferred(tray, true), L"打开设置");
    if (hasDesktop(tray) && tray.webInstalled)
      AppendMenuW(menu, MF_STRING | open, view == web ? workbench : web,
                  view == web ? L"用桌面打开" : L"用浏览器打开");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  }
  if (tray.absent) AppendMenuW(menu, MF_STRING | enabled, start, L"启动后台");
  if (tray.canStop && tray.mcp != -2) {
    const auto title = tray.mcp == 1 ? L"关闭 HTTP MCP" : tray.mcp == 0 ? L"开启 HTTP MCP" :
        tray.mcp == -3 ? L"HTTP MCP · 切换中" : L"HTTP MCP · 状态未知";
    AppendMenuW(menu, MF_STRING | (tray.mcp < 0 ? MF_GRAYED : enabled),
                tray.mcp == 1 ? disableMcp : enableMcp, title);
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
  AppendMenuW(menu, MF_STRING | enabled, quit, tray.absent ? L"退出托盘" : L"退出托盘（保留后台）");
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
  if (selected && (generation == tray.generation || localAction(tray, selected)))
    begin(window, tray, static_cast<Menu>(selected));
  else if (!tray.busy && GetTickCount64() - tray.checkedAt > 5000) begin(window, tray, refresh);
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
    case WM_DPICHANGED: case WM_SETTINGCHANGE: case WM_THEMECHANGED: case WM_DISPLAYCHANGE:
      SetTimer(window, iconLayout, 200, nullptr);
      return 0;
    case WM_TIMER:
      if (wp == iconLayout) {
        KillTimer(window, iconLayout);
        updateIcon(window, *tray);
        return 0;
      }
      if (wp == refreshHint || wp == delayedStatus) {
        if (wp == refreshHint && !tray->dirty) return 0;
        if (!tray->inMenu && !tray->busy) begin(window, *tray, refresh);
        return 0;
      }
      if (wp == iconRetry) { installIcon(window, *tray); return 0; }
      break;
    case trayMessage:
      // Hover also reconciles an older owner that cannot signal changes.
      if (LOWORD(lp) == NIN_POPUPOPEN) updateIcon(window, *tray);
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
      if (result) complete(window, *tray, *result);
      return 0;
    }
    case WM_CLOSE:
      if (!tray->busy && !tray->inMenu) begin(window, *tray, quit);
      return 0;
    case WM_DESTROY: {
      KillTimer(window, iconRetry);
      KillTimer(window, iconLayout);
      KillTimer(window, refreshHint);
      KillTimer(window, delayedStatus);
      auto icon = iconData(window, *tray);
      if (tray->icon) Shell_NotifyIconW(NIM_DELETE, &icon);
      PostQuitMessage(tray->icon ? 0 : 1);
      return 0;
    }
  }
  return DefWindowProcW(window, message, wp, lp);
}
} // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
  // Before creating any HWND, including dialogs and native popup menus.
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  int count = 0;
  auto argv = CommandLineToArgvW(GetCommandLineW(), &count);
  if (!argv) return 1;
  if (count == 5 && std::wstring(argv[1]) == L"--preferences") {
    const int result = preferenceClient(argv[2], argv[3], argv[4]);
    LocalFree(argv);
    return result;
  }
  if (count != 10) {
    LocalFree(argv);
    MessageBoxW(nullptr, L"请通过 ivoraige 托盘启动器运行。", L"ivoraige", MB_OK | MB_ICONERROR);
    return 2;
  }
  Tray tray;
  tray.node = argv[1];
  tray.bridge = argv[2];
  tray.dataDir = argv[3];
  tray.desktop = argv[4];
  const std::wstring key = argv[5];
  const std::wstring mode = argv[6];
  tray.key = key;
  tray.webInstalled = std::wstring(argv[7]) == L"web";
  const std::wstring intent = argv[8], host = argv[9];
  LocalFree(argv);
  if (key.size() != 64 || key.find_first_not_of(L"0123456789abcdef") != key.npos ||
      (mode != L"run" && mode != L"smoke" && mode != L"login")) return 2;
  if (mode == L"login") {
    // Recheck the local Web build, also required by the desktop preview.
    const auto suffix = std::wstring(L"\\tray\\bridge.mjs");
    if (tray.bridge.size() < suffix.size() ||
        tray.bridge.compare(tray.bridge.size() - suffix.size(), suffix.size(), suffix) != 0) return 2;
    const auto dist = tray.bridge.substr(0, tray.bridge.size() - suffix.size()) + L"\\dist\\";
    const auto attributes = GetFileAttributesW((dist + L"web\\index.html").c_str());
    tray.webInstalled = attributes != INVALID_FILE_ATTRIBUTES && !(attributes & FILE_ATTRIBUTE_DIRECTORY);
    if (tray.desktop.empty()) tray.desktop = dist + L"native\\ivoraige-desktop.exe";
  }
  tray.smoke = mode == L"smoke";
  const auto lockName = L"Local\\ivoraige-tray-" + key;
  Handle lock(CreateMutexW(nullptr, FALSE, lockName.c_str()));
  const bool duplicate = GetLastError() == ERROR_ALREADY_EXISTS;
  if (!lock.value) return 1;
  tray.preferBrowser = readPreference(tray, L"PreferWeb");
  tray.launchHost = readPreference(tray, L"AutoHost", true);
  tray.iconOnly = readPreference(tray, L"TrayOnly");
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
  const Menu initial = intent == L"--web" ? web : intent == L"--desktop" ? workbench :
      (intent == L"--tray-only" || tray.iconOnly) ? refresh : preferred(tray);
  const bool withHost = host == L"default" ? tray.launchHost : host == L"on";
  if (duplicate) {
    if (tray.smoke) return 3;
    if (initial != refresh) callBridge(tray, initial == web ? L"web" : L"workbench");
    else if (withHost) callBridge(tray, L"start");
    return 0;
  }
  Handle hideFlag(CreateEventW(nullptr, TRUE, tray.closeToTray, eventName(tray, L"hide").c_str()));
  Handle minimizeFlag(CreateEventW(nullptr, TRUE, tray.minimizeToTray, eventName(tray, L"minimize").c_str()));
  tray.hideEvent = hideFlag.value;
  tray.minimizeEvent = minimizeFlag.value;
  notification::GraphicsRuntime graphics;
  if (!graphics.token) return 1;
  notification::Icon artwork;
  tray.artwork = &artwork;
  Handle owner, changed(CreateEventW(nullptr, FALSE, FALSE, eventName(tray, L"tray-changed").c_str()));
  tray.owner = &owner;
  tray.changed = changed.value;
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
    begin(window, tray, initial == refresh && withHost ? start : initial);
  }
  MSG message{};
  // No interval polling. Only the authenticated bridge can supply state.
  // The auto-reset event is a hint, coalesced while a query or menu is active.
  for (;;) {
    HANDLE handles[2]{};
    DWORD countHandles = 0;
    if (owner.value) handles[countHandles++] = owner.value;
    if (changed.value && !tray.dirty) handles[countHandles++] = changed.value;
    const auto wait = MsgWaitForMultipleObjectsEx(countHandles, handles, INFINITE, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    if (wait == WAIT_FAILED) return 1;
    if (wait < countHandles) {
      if (handles[wait] == owner.value) owner.close();
      tray.dirty = true;
      SetTimer(window, refreshHint, 450, nullptr);
    }
    while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
      if (message.message == WM_QUIT) return static_cast<int>(message.wParam);
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}
