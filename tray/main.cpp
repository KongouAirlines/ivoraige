#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <strsafe.h>
#include <shlobj.h>
#include <sstream>
#include <filesystem>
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
constexpr UINT actionDone = WM_APP + 2;
constexpr UINT_PTR iconRetry = 1;
enum Menu : UINT { refresh = 1, start, workbench, settings, stop, quit, web, webSettings,
  enableMcp, disableMcp, exitAll, preferWeb, trayOnly, autoHost, login, hide, minimize, desktopOnly,
  preferDesktop, checkUpdates, fetchUpdate, applyUpdate, autoDownload, nextStart, remind, notifyWindows,
  installWeb, installDesktop, updateTick, updateRead };
constexpr UINT updateDone = WM_APP + 3;
constexpr UINT_PTR updateTimer = 3;
constexpr UINT_PTR delayedStatus = 2;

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
  bool managed = false, managedDesktop = false, updating = false;
  bool download = false, next = false, reminders = true, notifications = false;
  std::wstring version, updateText, notified;
  std::string phase;
  std::shared_ptr<Mailbox> updates = std::make_shared<Mailbox>();
  bool webInstalled = false, preferBrowser = false, iconOnly = false, launchHost = true;
  bool closeToTray = false, minimizeToTray = false, quitDesktopOnly = false;
  bool absent = false;
  int mcp = -1;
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
  // The cold-start transaction may be extracting a complete release. Never
  // race it by launching from the previous tree while it can still commit.
  const DWORD timeout = !wcscmp(action, L"boot") ? INFINITE :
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
  const UINT dpi = GetDpiForWindow(window);
  icon.hIcon = static_cast<HICON>(LoadImageW(nullptr, IDI_APPLICATION, IMAGE_ICON,
      GetSystemMetricsForDpi(SM_CXSMICON, dpi), GetSystemMetricsForDpi(SM_CYSMICON, dpi), LR_SHARED));
  if (!icon.hIcon) icon.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
  StringCchPrintfW(icon.szTip, ARRAYSIZE(icon.szTip), L"ivoraige: %s %s", tray.busy ? L"处理中" : tray.status, tray.summary.c_str());
  return icon;
}

void updateIcon(HWND window, const Tray& tray) {
  if (!tray.icon) return;
  auto icon = iconData(window, tray);
  Shell_NotifyIconW(NIM_MODIFY, &icon);
}

void installIcon(HWND window, Tray& tray) {
  auto icon = iconData(window, tray);
  tray.icon = Shell_NotifyIconW(NIM_ADD, &icon) != FALSE;
  if (tray.icon) {
    icon.uVersion = NOTIFYICON_VERSION_4;
    Shell_NotifyIconW(NIM_SETVERSION, &icon);
    KillTimer(window, iconRetry);
    if (tray.smoke) DestroyWindow(window);
  } else {
    if (tray.retries++ < 10 && SetTimer(window, iconRetry, 1000, nullptr)) return;
    KillTimer(window, iconRetry);
    if (!tray.smoke)
      MessageBoxW(window, L"Windows 通知区域不可用，未启动托盘。", L"ivoraige", MB_OK | MB_ICONERROR);
    DestroyWindow(window);
  }
}

bool hasDesktop(const Tray& tray) {
  if (tray.managedDesktop) return true;
  if (tray.desktop.empty()) return false;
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

void toggle(HWND window, Tray& tray, const wchar_t* name, bool& value, HANDLE event = nullptr) {
  const DWORD next = !value;
  if (RegSetKeyValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), name, REG_DWORD, &next, sizeof(next)) != ERROR_SUCCESS) {
    MessageBoxW(window, L"无法保存当前用户的偏好。", L"ivoraige", MB_OK | MB_ICONWARNING);
    return;
  }
  value = !value;
  if (event) {
    if (value) SetEvent(event);
    else ResetEvent(event);
  }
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
        L" " + quote(tray.desktop) + L" " + tray.key + L" run " +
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
    case updateTick: command = L"update-tick"; break;
    default: command = L"update-status"; break;
  }
  // Downloading an archive must not block window, host or exit commands.
  tray.updating = true;
  try {
    std::thread([window, config = tray, command, action] {
      Completion result{action, {}};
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

void begin(HWND window, Tray& tray, Menu action) {
  if (action >= checkUpdates) { updateRequest(window, tray, action); return; }
  if (tray.busy) return;
  if (action <= exitAll) KillTimer(window, delayedStatus);
  const wchar_t* command = nullptr;
  if (action == trayOnly || action == preferWeb || action == preferDesktop) {
    const DWORD choice = action;
    if (RegSetKeyValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), L"StartupView", REG_DWORD, &choice, sizeof(choice)) != ERROR_SUCCESS) {
      MessageBoxW(window, L"无法保存启动选项。", L"ivoraige", MB_OK | MB_ICONWARNING);
      return;
    }
    tray.iconOnly = action == trayOnly;
    tray.preferBrowser = action == preferWeb;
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
    default: return;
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
      if (MessageBoxW(window, (std::wstring(action == exitAll && tray.quitDesktopOnly
          ? L"关闭本应用的桌面窗口？托盘和后台继续运行。"
          : action == exitAll
            ? L"关闭桌面窗口、停止当前后台并退出托盘？运行中的任务及其他入口将受影响。"
            : L"停止当前后台？将先关闭桌面窗口，正在运行的任务和其他入口将受影响。托盘保留。")
          + L"\n\n" + tray.summary + L"\n" + tray.dataDir).c_str(),
          L"ivoraige", MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING) != IDYES) return;
      command = L"stop";
      break;
  }
  if (!command) return;
  tray.busy = true;
  updateIcon(window, tray);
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
    tray.busy = false;
    tray.status = L"无法提交操作";
    updateIcon(window, tray);
  }
}

void complete(HWND window, Tray& tray, const Completion& result) {
  tray.busy = false;
  std::istringstream input(result.output);
  std::string state, gen;
  int flag = -1, running = -1, queued = -1;
  input >> state >> gen >> flag >> running >> queued;
  tray.generation.assign(gen.begin(), gen.end());
  tray.canStop = gen.size() == 36 && (state == "ready" || state == "limited" || state == "failed" ||
                                     state == "draining" || state == "stopping");
  tray.absent = state == "absent" || state == "released";
  tray.mcp = state == "ready" && tray.canStop ? flag : -1;
  tray.summary.clear();
  if (state == "ready" || state == "limited") {
    tray.status = L"后台可用";
    if (running >= 0 && queued >= 0) {
      tray.summary = L"运行中 " + std::to_wstring(running) + L" · 排队 " + std::to_wstring(queued);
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
  if (result.action == exitAll && tray.absent) { DestroyWindow(window); return; }
  updateIcon(window, tray);
  if (state == "opening" || state == "opening-web") tray.openingChecks = 3;
  else if (state == "ready" || result.action != refresh) tray.openingChecks = 0;
  else if (tray.openingChecks) --tray.openingChecks;
  tray.checkedAt = GetTickCount64();
  if (tray.openingChecks || state == "desktop-closed" ||
      (result.action == start && state == "ready"))
    SetTimer(window, delayedStatus, 1200, nullptr);
  if ((result.action == stop || result.action == exitAll) && !tray.absent && state != "desktop-closed")
    MessageBoxW(window, tray.status, L"ivoraige", MB_OK | MB_ICONINFORMATION);
}

void showMenu(HWND window, Tray& tray) {
  if (tray.inMenu) return;
  auto menu = CreatePopupMenu();
  if (!menu) return;
  tray.inMenu = true;
  const UINT enabled = tray.busy ? MF_GRAYED : MF_ENABLED;
  const auto view = preferred(tray);
  AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, tray.busy ? L"正在处理…" : tray.status);
  if (tray.reminders && !tray.updating && (tray.phase == "ready" || tray.phase == "available" || tray.phase == "pending"))
    AppendMenuW(menu, MF_STRING | (tray.phase == "pending" ? MF_GRAYED : MF_ENABLED),
                tray.phase == "ready" ? applyUpdate : fetchUpdate, tray.updateText.c_str());
  if (!tray.summary.empty()) AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, tray.summary.c_str());
  AppendMenuW(menu, MF_STRING | enabled, refresh, L"刷新状态");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  if (view != refresh) {
    AppendMenuW(menu, MF_STRING | enabled, view, L"打开工作台");
    AppendMenuW(menu, MF_STRING | enabled, preferred(tray, true), L"打开设置");
    if (hasDesktop(tray) && tray.webInstalled)
      AppendMenuW(menu, MF_STRING | enabled, view == web ? workbench : web,
                  view == web ? L"用桌面打开" : L"用浏览器打开");
  } else if (tray.managed) {
    const auto install = CreatePopupMenu();
    AppendMenuW(install, MF_STRING, installDesktop, L"桌面工作台");
    AppendMenuW(install, MF_STRING, installWeb, L"Web 工作台");
    AppendMenuW(menu, MF_POPUP | (tray.updating ? MF_GRAYED : MF_ENABLED), reinterpret_cast<UINT_PTR>(install), L"安装工作台");
  } else AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, L"未配置工作台下载源");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  if (!tray.canStop) AppendMenuW(menu, MF_STRING | enabled, start, L"启动后台");
  AppendMenuW(menu, MF_STRING | (tray.mcp < 0 ? MF_GRAYED : enabled), tray.mcp == 1 ? disableMcp : enableMcp,
              tray.mcp < 0 ? L"HTTP MCP · 不可用或状态未知" : tray.mcp == 1 ? L"关闭 HTTP MCP" : L"开启 HTTP MCP");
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
  option(startup, login, L"登录时自动启动", !tray.startup.empty() && GetFileAttributesW(tray.startup.c_str()) != INVALID_FILE_ATTRIBUTES);
  AppendMenuW(menu, MF_POPUP | enabled, reinterpret_cast<UINT_PTR>(startup), L"启动");
  if (hasDesktop(tray)) {
    const auto windows = CreatePopupMenu();
    option(windows, hide, L"关闭主窗时隐藏到托盘", tray.closeToTray);
    option(windows, minimize, L"最小化主窗时隐藏到托盘", tray.minimizeToTray);
    option(windows, desktopOnly, L"退出时仅关闭桌面", tray.quitDesktopOnly);
    AppendMenuW(menu, MF_POPUP | enabled, reinterpret_cast<UINT_PTR>(windows), L"窗口与退出");
  }
  const auto updates = CreatePopupMenu();
  if (tray.managed) {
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
  } else {
    DestroyMenu(updates);
    AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, L"更新 · 未配置来源");
  }
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING | enabled, quit, L"退出托盘（后台继续运行）");
  AppendMenuW(menu, MF_STRING | (tray.canStop || tray.absent || tray.quitDesktopOnly ? enabled : MF_GRAYED),
              exitAll, tray.quitDesktopOnly ? L"仅退出桌面…" : L"退出 ivoraige…");
  POINT cursor{};
  GetCursorPos(&cursor);
  SetForegroundWindow(window);
  const auto selected = static_cast<UINT>(TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                                                       cursor.x, cursor.y, 0, window, nullptr));
  PostMessageW(window, WM_NULL, 0, 0);
  DestroyMenu(menu);
  auto icon = iconData(window, tray);
  Shell_NotifyIconW(NIM_SETFOCUS, &icon);
  tray.inMenu = false;
  if (tray.managed && !tray.updating && !selected) updateRequest(window, tray, updateRead);
  if (selected) begin(window, tray, static_cast<Menu>(selected));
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
  switch (message) {
    case WM_DPICHANGED: updateIcon(window, *tray); return 0;
    case updateDone: {
      std::optional<Completion> result;
      {
        const std::lock_guard guard(tray->updates->mutex);
        result.swap(tray->updates->result);
      }
      if (result) updateResult(window, *tray, *result);
      return 0;
    }
    case WM_TIMER:
      if (wp == updateTimer) {
        if (!tray->inMenu && !tray->updating) updateRequest(window, *tray, updateTick);
        return 0;
      }
      if (wp == delayedStatus && !tray->inMenu) { begin(window, *tray, refresh); return 0; }
      if (wp == iconRetry) { installIcon(window, *tray); return 0; }
      break;
    case trayMessage:
      if (LOWORD(lp) == NIN_POPUPOPEN && tray->managed && !tray->updating &&
          GetTickCount64() - tray->checkedAt > 5000) updateRequest(window, *tray, updateRead);
      // Refresh on demand rather than polling an idle machine.
      if (LOWORD(lp) == NIN_POPUPOPEN && !tray->busy && !tray->inMenu &&
          GetTickCount64() - tray->checkedAt > 5000) begin(window, *tray, refresh);
      if (LOWORD(lp) == WM_CONTEXTMENU || LOWORD(lp) == NIN_SELECT || LOWORD(lp) == NIN_KEYSELECT ||
          LOWORD(lp) == WM_RBUTTONUP) showMenu(window, *tray);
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
      if (!tray->busy && !tray->inMenu) DestroyWindow(window);
      return 0;
    case WM_DESTROY: {
      KillTimer(window, iconRetry);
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
  // Before creating any HWND, including dialogs. Native popup menus inherit
  // Per Monitor v2, so Windows does not bitmap-stretch the menu text.
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  int count = 0;
  auto argv = CommandLineToArgvW(GetCommandLineW(), &count);
  if (!argv) return 1;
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
      (mode != L"run" && mode != L"smoke")) return 2;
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
  tray.quitDesktopOnly = readPreference(tray, L"DesktopOnly");
  DWORD choice = 0, bytes = sizeof(choice);
  if (RegGetValueW(HKEY_CURRENT_USER, prefKey(tray).c_str(), L"StartupView", RRF_RT_REG_DWORD,
                   nullptr, &choice, &bytes) == ERROR_SUCCESS) {
    tray.iconOnly = choice == trayOnly;
    tray.preferBrowser = choice == preferWeb;
  }
  tray.startup = startupLink(tray);
  const auto channel = std::filesystem::path(tray.bridge).parent_path().parent_path() / L"desktop-channel.json";
  tray.managed = !tray.smoke && GetFileAttributesW(channel.c_str()) != INVALID_FILE_ATTRIBUTES;
  if (tray.managed) {
    SetLastError(ERROR_SUCCESS);
    Handle live(OpenEventW(SYNCHRONIZE, FALSE, eventName(tray, L"workbench").c_str()));
    const bool safeBoot = !duplicate && !live.value && GetLastError() == ERROR_FILE_NOT_FOUND;
    const auto active = callBridge(tray, !safeBoot ? L"active" : L"boot");
    tray.managedDesktop = active == "desktop";
    if (tray.managedDesktop || active == "web") tray.webInstalled = true;
  }
  const Menu initial = intent == L"--web" ? web : intent == L"--desktop" ? workbench :
      (intent == L"--tray-only" || tray.iconOnly) ? refresh : preferred(tray);
  if (duplicate) {
    if (tray.smoke) return 3;
    if (initial != refresh) callBridge(tray, initial == web ? L"web" : L"workbench");
    return 0;
  }
  Handle hideFlag(CreateEventW(nullptr, TRUE, tray.closeToTray, eventName(tray, L"hide").c_str()));
  Handle minimizeFlag(CreateEventW(nullptr, TRUE, tray.minimizeToTray, eventName(tray, L"minimize").c_str()));
  tray.hideEvent = hideFlag.value;
  tray.minimizeEvent = minimizeFlag.value;
  tray.taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  const auto className = L"ivoraige.Tray";
  WNDCLASSW windowClass{};
  windowClass.lpfnWndProc = windowProc;
  windowClass.hInstance = instance;
  windowClass.lpszClassName = className;
  if (!RegisterClassW(&windowClass)) return 1;
  // Invisible top-level window receives Explorer's restart broadcast; no renderer.
  const auto window = CreateWindowExW(WS_EX_TOOLWINDOW, className, L"ivoraige", WS_POPUP,
                                     0, 0, 0, 0, nullptr, nullptr, instance, &tray);
  if (!window) return 1;
  installIcon(window, tray);
  if (IsWindow(window) && !tray.smoke) {
    const bool withHost = host == L"default" ? tray.launchHost : host == L"on";
    begin(window, tray, initial == refresh && withHost ? start : initial);
    if (tray.managed) {
      SetTimer(window, updateTimer, 3600000, nullptr);
      updateRequest(window, tray, updateTick);
    }
  }
  MSG message{};
  BOOL result;
  while ((result = GetMessageW(&message, nullptr, 0, 0)) > 0) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }
  return result == -1 ? 1 : static_cast<int>(message.wParam);
}
