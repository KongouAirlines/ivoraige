// Test-only menu driver. Target only the tray PID created by this fixture.
// No system-wide keyboard/mouse input and no extra command path in the app.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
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

int wmain(int argc, wchar_t** argv) {
  if (argc != 3 || !(owned = wcstoul(argv[1], nullptr, 10))) return 1;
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
  UINT desired = wcstoul(argv[2], nullptr, 10);
  PostMessageW(window, WM_APP+1, 0, WM_CONTEXTMENU);
  for (int tick = 0; tick < 200; ++tick) {
    Sleep(10);
    auto popup = find(L"#32768");
    if (!popup) continue;
    auto menu = reinterpret_cast<HMENU>(SendMessageW(popup, 0x01E1 /* MN_GETHMENU */, 0, 0));
    if (!menu || GetMenuItemCount(menu) < 1) continue;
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
