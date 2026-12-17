#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <strsafe.h>
#include "../native/windows/observer.h"
#include <sstream>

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
enum Menu : UINT { refresh = 1, start, workbench, settings, stop, quit, mcpOn, mcpOff };

struct Completion {
  Menu action;
  std::string output;
  ivoraige::observer::Process owner;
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
  std::wstring node, bridge, dataDir, desktop;
  std::wstring generation, summary;
  ivoraige::observer::Process owner;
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
  std::wstring command = quote(config.node) + L" " + quote(config.bridge) + L" " + quote(action) +
    L" " + quote(config.dataDir) + L" " + quote(config.desktop) + L" " + quote(config.generation);
  if (!CreateProcessW(config.node.c_str(), command.data(), nullptr, nullptr, TRUE,
                      CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
                      nullptr, nullptr, &startup.StartupInfo, &process)) return {};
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
  icon.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
  StringCchPrintfW(icon.szTip, ARRAYSIZE(icon.szTip), L"ivoraige: %s%s%s", tray.busy && !tray.refreshing ? L"处理中" : tray.status,
                   tray.summary.empty() ? L"" : L" · ", tray.summary.c_str());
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
  if (tray.desktop.empty()) return false;
  const auto attrs = GetFileAttributesW(tray.desktop.c_str());
  return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_DIRECTORY);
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

void begin(HWND window, Tray& tray, Menu action) {
  if (tray.busy) return;
  const wchar_t* command = nullptr;
  switch (action) {
    case refresh: break;
    case start: command = L"start"; break;
    case settings: command = L"settings"; break;
    case workbench: command = L"workbench"; break;
    case mcpOn:
    case mcpOff:
      command = mcpCommand(tray, action);
      break;
    case stop:
      if (!tray.canStop || tray.generation.empty()) return;
      if (MessageBoxW(window, (L"停止本机宿主会暂停接收新任务，并可能影响正在进行的任务及其他入口。\n"
                               L"只退出托盘不影响宿主。仍要停止吗？\n\n" + tray.dataDir).c_str(),
                      L"停止 ivoraige 宿主", MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING) != IDYES) return;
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
      if (action == refresh) result.output = ivoraige::observer::observe(config.dataDir, config.cancel, &result.owner);
      else try { result.output = callBridge(config, command); } catch (...) {}
      {
        const std::lock_guard guard(config.mailbox->mutex);
        config.mailbox->result.emplace(std::move(result));
      }
      // Never accept data or process pointers from a posted window message.
      PostMessageW(window, actionDone, 0, 0);
    });
  } catch (...) {
    tray.busy = tray.refreshing = false;
    tray.status = L"无法提交操作";
    updateIcon(window, tray);
  }
}

// Only the authenticated native observer may arm menu actions. A successful
// bridge response describes the requested state at readback, not a new target.
std::string applyObservation(Tray& tray, const Completion& result) {
  const auto previousGeneration = tray.generation;
  tray.generation.clear();
  tray.summary.clear();
  tray.canStop = false;
  tray.mcp = -1;
  std::istringstream fields(result.output);
  std::string state, gen;
  fields >> state >> gen;
  if (result.action != refresh && !mcpAction(result.action)) return state;
  if (result.action == refresh) tray.owner = result.owner;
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
    if (running >= 0 && queued >= 0)
      tray.summary = L"运行中 " + std::to_wstring(running) + L" · 排队 " + std::to_wstring(queued);
    if (result.action == refresh) tray.mcp = mcp;
  }
  if (result.action == refresh) {
    tray.generation = generation;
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
  if (state == "ready") tray.status = L"宿主可用";
  else if (state == "absent") tray.status = L"没有已登记的宿主";
  else if (state == "starting" || state == "pending-start") tray.status = L"启动中或尚未确认";
  else if (state == "start-failed") tray.status = L"宿主启动失败；可从终端查看错误";
  else if (state == "draining" || state == "stopping" || state == "pending-stop") tray.status = L"停止中或尚未确认";
  else if (state == "blocked") tray.status = L"停止受阻；请检查本机宿主";
  else if (state == "failed") tray.status = L"宿主报告故障";
  else if (state == "stopped") tray.status = L"原宿主已退出";
  else if (state == "stopped-unconfirmed") tray.status = L"原宿主已退出，清理结果未知";
  else if (state == "temporary") tray.status = L"检测到临时命令登记，可尝试启动";
  else if (state == "changed") tray.status = L"宿主已变更，请刷新状态";
  else if (state == "mcp-failed") tray.status = L"未确认 HTTP MCP 已切换，请刷新状态";
  else if (state == "no-desktop") tray.status = L"桌面端不可用";
  else if (state == "opening") tray.status = L"已请求打开桌面窗口";
  else tray.status = L"无法确认宿主状态";
  updateIcon(window, tray);
  if (result.action != refresh) scheduleRefresh(window, tray);
  if ((result.action == stop && state != "stopped") || (mcpAction(result.action) && state != "ready"))
    MessageBoxW(window, tray.status, L"ivoraige 宿主", MB_OK | MB_ICONINFORMATION);
}

void quitTray(HWND window, Tray& tray) {
  if (tray.refreshing) {
    tray.closePending = true;
    SetEvent(tray.cancel);
  } else if (!tray.busy) DestroyWindow(window);
}

void showMenu(HWND window, Tray& tray) {
  if (tray.inMenu) return;
  auto menu = CreatePopupMenu();
  if (!menu) return;
  tray.inMenu = true;
  const auto displayed = tray.generation;
  const UINT enabled = tray.busy ? MF_GRAYED : MF_ENABLED;
  const UINT desktop = hasDesktop(tray) ? enabled : MF_GRAYED;
  AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, tray.busy ? L"正在处理…" : tray.status);
  if (!tray.summary.empty()) AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, tray.summary.c_str());
  AppendMenuW(menu, MF_STRING | enabled, refresh, L"刷新宿主状态");
  AppendMenuW(menu, MF_STRING | enabled, start, L"启动宿主");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING | desktop, workbench, L"打开工作台");
  AppendMenuW(menu, MF_STRING | desktop, settings, L"打开设置");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  const auto action = tray.mcp == 1 ? mcpOff : mcpOn;
  const wchar_t* label = tray.mcp == 1 ? L"关闭 HTTP MCP" : tray.mcp == 0 ? L"开启 HTTP MCP" :
                         tray.mcp == -3 ? L"HTTP MCP 正在切换…" : L"HTTP MCP 不可用";
  AppendMenuW(menu, MF_STRING | (mcpCommand(tray, action) ? enabled : MF_GRAYED), action, label);
  AppendMenuW(menu, MF_STRING | (tray.canStop ? enabled : MF_GRAYED), stop, L"停止宿主…");
  AppendMenuW(menu, MF_STRING | (tray.refreshing ? MF_ENABLED : enabled), quit, L"退出托盘（宿主继续运行）");
  POINT cursor{};
  GetCursorPos(&cursor);
  SetForegroundWindow(window);
  const auto selected = static_cast<UINT>(TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                                                       cursor.x, cursor.y, 0, window, nullptr));
  PostMessageW(window, WM_NULL, 0, 0);
  DestroyMenu(menu);
  auto icon = iconData(window, tray);
  Shell_NotifyIconW(NIM_SETFOCUS, &icon);
  if (selected == quit) quitTray(window, tray);
  else if (selected >= refresh && selected < stop) begin(window, tray, static_cast<Menu>(selected));
  else if (displayed == tray.generation && (selected == stop || selected == action))
    begin(window, tray, static_cast<Menu>(selected));
  tray.inMenu = false;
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
    case WM_TIMER:
      if (wp == iconRetry) { installIcon(window, *tray); return 0; }
      if (wp == refreshHint && tray->dirty) {
        if (!tray->busy && !tray->inMenu) begin(window, *tray, refresh);
        return 0;
      }
      break;
    case trayMessage:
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
      if (!tray->inMenu) quitTray(window, *tray);
      return 0;
    case WM_DESTROY: {
      KillTimer(window, iconRetry);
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
  if (count != 7) {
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
  LocalFree(argv);
  if (key.size() != 64 || key.find_first_not_of(L"0123456789abcdef") != key.npos ||
      (mode != L"run" && mode != L"smoke")) return 2;
  tray.smoke = mode == L"smoke";
  const auto lockName = L"Local\\ivoraige-tray-" + key;
  Handle lock(CreateMutexW(nullptr, FALSE, lockName.c_str()));
  if (!lock.value) return 1;
  if (GetLastError() == ERROR_ALREADY_EXISTS) return tray.smoke ? 3 : 0;
  const auto changedName = L"Local\\ivoraige-tray-changed-" + key;
  Handle changed(CreateEventW(nullptr, FALSE, FALSE, changedName.c_str()));
  tray.changed = changed.value;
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
  if (IsWindow(window) && !tray.smoke) begin(window, tray, refresh);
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
        tray.canStop = false;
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
