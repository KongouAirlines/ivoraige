// Test-only menu driver. Target only the tray PID created by this fixture.
// No system-wide keyboard/mouse input and no extra command path in the app.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <psapi.h>
#include "../../tray/icon.h"
#pragma comment(lib, "Shell32.lib")
#pragma comment(lib, "Gdi32.lib")
#pragma comment(lib, "Advapi32.lib")
#include <cstdio>
#include <clocale>
#include <string>

DWORD owned;
HWND find(const wchar_t* type) {
  HWND next = nullptr;
  while ((next = FindWindowExW(nullptr, next, type, nullptr))) {
    DWORD pid = 0;
    GetWindowThreadProcessId(next, &pid);
    if (pid == owned) return next;
  }
  return nullptr;
}

// Save only the fixture's popup. Never capture the desktop or other windows.
bool saveBitmap(HBITMAP bitmap, const wchar_t* path) {
  Gdiplus::Bitmap image(bitmap, nullptr);
  const CLSID png = {0x557cf406,0x1a04,0x11d3,{0x9a,0x73,0x00,0x00,0xf8,0x1e,0xf3,0x2e}};
  return image.Save(path, &png) == Gdiplus::Ok;
}

bool snapshot(HWND popup, const wchar_t* path) {
  notification::GraphicsRuntime runtime;
  RECT r{};
  if (!runtime.token || !GetWindowRect(popup, &r)) return false;
  HDC screen = GetDC(popup), dc = CreateCompatibleDC(screen);
  HBITMAP bitmap = CreateCompatibleBitmap(screen, r.right-r.left, r.bottom-r.top);
  const auto old = SelectObject(dc, bitmap);
  const bool drawn = PrintWindow(popup, dc, 0) != FALSE;
  SelectObject(dc, old);
  const bool saved = drawn && saveBitmap(bitmap, path);
  DeleteObject(bitmap);
  DeleteDC(dc);
  ReleaseDC(popup, screen);
  return saved;
}

int samples(const wchar_t* path) {
  notification::GraphicsRuntime runtime;
  if (!runtime.token) return 9;
  HDC screen = GetDC(nullptr), dc = CreateCompatibleDC(screen);
  HBITMAP bitmap = CreateCompatibleBitmap(screen, 216, 108);
  const auto old = SelectObject(dc, bitmap);
  bool drawn = true;
  for (int row = 0; row < 3; ++row) {
    const int size = GetSystemMetricsForDpi(SM_CXSMICON, 96 + 24 * row);
    for (int col = 0; col < 6; ++col) {
      RECT r{36*col,36*row,36*(col+1),36*(row+1)};
      FillRect(dc, &r, static_cast<HBRUSH>(GetStockObject(col < 3 ? WHITE_BRUSH : BLACK_BRUSH)));
      const auto icon = notification::render(size, static_cast<notification::Mark>(col % 3), col < 3);
      if (!icon || !DrawIconEx(dc, r.left+(36-size)/2, r.top+(36-size)/2, icon, size, size, 0, nullptr, DI_NORMAL)) drawn = false;
      if (icon) DestroyIcon(icon);
    }
  }
  SelectObject(dc, old);
  const bool saved = drawn && saveBitmap(bitmap, path);
  DeleteObject(bitmap);
  DeleteDC(dc);
  ReleaseDC(nullptr, screen);
  return saved ? 0 : 9;
}

int wmain(int argc, wchar_t** argv) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (argc == 3 && !wcscmp(argv[1], L"samples")) return samples(argv[2]);
  if ((argc != 3 && argc != 6) || !(owned = wcstoul(argv[1], nullptr, 10))) return 1;
  setlocale(LC_ALL, ".UTF8");
  if (!wcscmp(argv[2], L"window-state")) {
    // The fixture uses this probe with exactly one desktop view.
    HWND candidate = nullptr;
    while ((candidate = FindWindowExW(nullptr, candidate, nullptr, nullptr))) {
      DWORD pid = 0;
      GetWindowThreadProcessId(candidate, &pid);
      if (pid != owned) continue;
      RECT rect{};
      if (!GetWindowRect(candidate, &rect)) continue;
      // Minimized Win32 windows can have icon-sized rectangles.
      if (GetWindow(candidate, GW_OWNER) || !GetWindowTextLengthW(candidate)) continue;
      if (!IsIconic(candidate) && rect.right - rect.left < 100) continue;
      std::puts(!IsWindowVisible(candidate) ? "hidden" : IsIconic(candidate) ? "minimized" : "visible");
      return 0;
    }
    return 2;
  }
  auto window = find(L"ivoraige.Tray");
  if (!window) return 2;
  if (!AreDpiAwarenessContextsEqual(GetWindowDpiAwarenessContext(window), DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
    return 8;
  if (!wcscmp(argv[2], L"close")) return PostMessageW(window, WM_CLOSE, 0, 0) ? 0 : 2;
  std::printf("PMv2 dpi=%u\n", GetDpiForWindow(window));
  RECT rect{};
  if (notification::bounds(window, rect))
    std::printf("icon dpi=%u bounds=%ld,%ld %ldx%ld\n", notification::iconDpi(window), rect.left, rect.top,
                rect.right - rect.left, rect.bottom - rect.top);
  if (!wcscmp(argv[2], L"remove-icon")) {
    // Simulate the shell losing this fixture's entry without restarting Explorer.
    NOTIFYICONDATAW id{};
    id.cbSize = sizeof(id);
    id.hWnd = window;
    id.uID = 1;
    if (!notification::bounds(window, rect) || !Shell_NotifyIconW(NIM_DELETE, &id)) return 10;
    for (int attempt = 0; attempt < 20; ++attempt) {
      if (!notification::bounds(window, rect)) return 0;
      Sleep(25);
    }
    return 10;
  }
  if (!wcscmp(argv[2], L"restore"))
    return PostMessageW(window, RegisterWindowMessageW(L"TaskbarCreated"), 0, 0) ? 0 : 2;
  if (!wcscmp(argv[2], L"sample")) {
    EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR monitor, HDC, LPRECT r, LPARAM) -> BOOL {
      UINT x = 0, y = 0;
      GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &x, &y);
      std::printf("monitor dpi=%u at %ld,%ld to %ld,%ld\n", x, r->left, r->top, r->right, r->bottom);
      return TRUE;
    }, 0);
    HANDLE process = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, FALSE, owned);
    PROCESS_MEMORY_COUNTERS_EX m{};
    FILETIME created, exited, kernel, user;
    if (!process || !GetProcessMemoryInfo(process, reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&m), sizeof(m)) ||
        !GetProcessTimes(process, &created, &exited, &kernel, &user)) return 9;
    const auto ticks = [](FILETIME t) { return (static_cast<ULONGLONG>(t.dwHighDateTime)<<32) | t.dwLowDateTime; };
    std::printf("private=%zu working=%zu cpu100ns=%llu gdi=%lu user=%lu\n", m.PrivateUsage, m.WorkingSetSize,
                ticks(kernel)+ticks(user), GetGuiResources(process, GR_GDIOBJECTS), GetGuiResources(process, GR_USEROBJECTS));
    CloseHandle(process);
    return 0;
  }
  UINT desired = wcstoul(argv[2], nullptr, 10);
  const auto anchor = argc == 6 ? MAKEWPARAM(_wtoi(argv[3]), _wtoi(argv[4])) : 0;
  PostMessageW(window, WM_APP+1, anchor, WM_CONTEXTMENU);
  for (int tick = 0; tick < 200; ++tick) {
    Sleep(10);
    auto popup = find(L"#32768");
    if (!popup) continue;
    auto menu = reinterpret_cast<HMENU>(SendMessageW(popup, 0x01E1 /* MN_GETHMENU */, 0, 0));
    if (!menu || GetMenuItemCount(menu) < 1) continue;
    std::printf("popup dpi=%u\n", GetDpiForWindow(popup));
    if (argc == 6) {
      Sleep(200);
      if (!snapshot(popup, argv[5])) { PostMessageW(window, WM_CANCELMODE, 0, 0); return 9; }
    }
    int index = -1;
    bool found = false;
    wchar_t label[160];
    for (int i = 0; i < GetMenuItemCount(menu); ++i) {
      GetMenuStringW(menu, i, label, 160, MF_BYPOSITION);
      const auto id = GetMenuItemID(menu, i);
      const auto state = GetMenuState(menu, i, MF_BYPOSITION);
      std::printf("%u %s %ls\n", id, state & (MF_GRAYED|MF_DISABLED) ? "-" : "+", label);
      if (auto submenu = GetSubMenu(menu, i); !desired && submenu) {
        for (int item = 0; item < GetMenuItemCount(submenu); ++item) {
          GetMenuStringW(submenu, item, label, 160, MF_BYPOSITION);
          std::printf("   %s %ls\n", GetMenuState(submenu, item, MF_BYPOSITION) & MF_CHECKED ? "*" : "-", label);
        }
      }
      if (state & MF_SEPARATOR) continue;
      if (id == desired && desired && !(state & (MF_GRAYED|MF_DISABLED))) { found = true; index = i; break; }
    }
    if (!found) {
      PostMessageW(window, WM_CANCELMODE, 0, 0);
      return desired ? 3 : 0;
    }
    auto key = [&](WPARAM v) {
      PostMessageW(window, WM_KEYDOWN, v, 1);
      PostMessageW(window, WM_KEYUP, v, 1);
    };
    key(VK_HOME);
    for (int i = 0; i < 24; ++i) {
      Sleep(25);
      if (!IsMenu(menu)) return 7;
      if (GetMenuState(menu, index, MF_BYPOSITION) & MF_HILITE) break;
      key(VK_DOWN);
    }
    if (!(GetMenuState(menu, index, MF_BYPOSITION) & MF_HILITE)) {
      PostMessageW(window, WM_CANCELMODE, 0, 0);
      return 7;
    }
    key(VK_RETURN);
    if (desired == 5 || desired == 11) {
      for (int i = 0; i < 150; ++i) {
        Sleep(20);
        auto dialog = find(L"#32770");
        if (dialog && GetDlgItem(dialog, IDYES)) {
          SendMessageW(GetDlgItem(dialog, IDYES), BM_CLICK, 0, 0);
          return 0;
        }
      }
      return 5;
    }
    return 0;
  }
  PostMessageW(window, WM_CANCELMODE, 0, 0);
  return 4;
}
