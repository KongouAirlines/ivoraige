#pragma once
#include <objidl.h>
#include <gdiplus.h>
#include <shellscalingapi.h>
#pragma comment(lib, "Gdiplus.lib")
#pragma comment(lib, "Shcore.lib")

namespace notification {
enum class Mark { idle, active, warning };

struct GraphicsRuntime {
  GraphicsRuntime(const GraphicsRuntime&) = delete;
  GraphicsRuntime& operator=(const GraphicsRuntime&) = delete;
  ULONG_PTR token = 0;
  GraphicsRuntime() {
    Gdiplus::GdiplusStartupInput input;
    if (Gdiplus::GdiplusStartup(&token, &input, nullptr) != Gdiplus::Ok) token = 0;
  }
  ~GraphicsRuntime() { if (token) Gdiplus::GdiplusShutdown(token); }
};

inline bool bounds(HWND window, RECT& area) {
  NOTIFYICONIDENTIFIER id{};
  id.cbSize = sizeof(id);
  id.hWnd = window;
  id.uID = 1;
  return SUCCEEDED(Shell_NotifyIconGetRect(&id, &area)) && !IsRectEmpty(&area) &&
    MonitorFromRect(&area, MONITOR_DEFAULTTONULL);
}

inline UINT iconDpi(HWND window) {
  RECT area{};
  UINT x = 0, y = 0;
  if (bounds(window, area) &&
      SUCCEEDED(GetDpiForMonitor(MonitorFromRect(&area, MONITOR_DEFAULTTONEAREST), MDT_EFFECTIVE_DPI, &x, &y)) && x)
    return x;
  // Before NIM_ADD and while Explorer rebuilds the overflow area.
  const auto dpi = GetDpiForWindow(FindWindowW(L"Shell_TrayWnd", nullptr));
  return dpi ? dpi : GetDpiForSystem();
}

inline bool lightShell() {
  DWORD light = 1, bytes = sizeof(light);
  RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
               L"SystemUsesLightTheme", RRF_RT_REG_DWORD, nullptr, &light, &bytes);
  return light != 0;
}

// The C1 path in brand/ivoraige-mark-{day,night}.svg, rendered directly at
// the notification area's small-icon size. Badges also differ by silhouette.
inline HICON render(int size, Mark state, bool light) {
  using namespace Gdiplus;
  Bitmap bitmap(size, size, PixelFormat32bppARGB);
  {
    Graphics g(&bitmap);
    g.Clear(Color(0, 0, 0, 0));
    g.SetSmoothingMode(SmoothingModeAntiAlias);
    g.SetPixelOffsetMode(PixelOffsetModeHalf);
    g.ScaleTransform(size / 100.f, size / 100.f);
    GraphicsPath mark;
    mark.AddBezier(1.014f,63.6f, 35.878f,58.8f, 67.635f,67.5f, 83.986f,89.f);
    mark.AddBezier(83.986f,89.f, 79.257f,65.f, 53.716f,38.197f, 11.824f,38.197f);
    mark.AddLine(1.014f,38.197f, 1.014f,0.f);
    mark.AddBezier(64.662f,0.f, 85.743f,0.f, 99.662f,14.595f, 99.662f,35.811f);
    mark.AddLine(99.662f,100.f, 35.203f,100.f);
    mark.AddBezier(35.203f,100.f, 14.257f,100.f, 1.014f,85.405f, 1.014f,66.081f);
    mark.CloseFigure();
    SolidBrush ink(light ? Color(35,85,68) : Color(171,198,168));
    g.FillPath(&ink, &mark);
    if (state == Mark::active) {
      SolidBrush rim(Color(255,252,243)), busy(Color(21,94,158));
      g.FillEllipse(&rim, 45,0,55,55);
      g.FillEllipse(&busy, 50,5,45,45);
      Pen clock(Color(255,255,255), 7.f);
      g.DrawLine(&clock, 72,13,72,29);
      g.DrawLine(&clock, 71,27,84,33);
    } else if (state == Mark::warning) {
      Point shape[] = {{70,0},{100,30},{70,60},{40,30}};
      SolidBrush rim(Color(255,252,243)), warning(Color(172,44,31));
      g.FillPolygon(&warning, shape, 4);
      Pen border(Color(255,252,243), 4.f);
      g.DrawPolygon(&border, shape, 4);
      g.FillRectangle(&rim, 66,13,8,19);
      g.FillRectangle(&rim, 66,37,8,8);
    }
  }
  HICON result = nullptr;
  return bitmap.GetHICON(&result) == Ok ? result : nullptr;
}

struct Icon {
  Icon() = default;
  Icon(const Icon&) = delete;
  Icon& operator=(const Icon&) = delete;
  HICON handle = nullptr;
  int size = 0;
  Mark mark = Mark::idle;
  bool light = true;
  ~Icon() { if (handle) DestroyIcon(handle); }
  HICON get(HWND window, Mark next) {
    const int pixels = GetSystemMetricsForDpi(SM_CXSMICON, iconDpi(window));
    const bool day = lightShell();
    if (!handle || pixels != size || next != mark || day != light) {
      if (auto replacement = render(pixels, next, day)) {
        if (handle) DestroyIcon(handle);
        handle = replacement;
        size = pixels;
        mark = next;
        light = day;
      }
    }
    return handle;
  }
};
} // namespace notification
