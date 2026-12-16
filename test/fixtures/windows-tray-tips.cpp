// SPDX-License-Identifier: MIT
// Run the production window, event loop, worker and tooltip formatter without
// registering in Explorer or delivering mouse, menu or activation messages.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <fstream>
#include "../../native/windows/observer.h"

static BOOL WINAPI recordTip(DWORD action, PNOTIFYICONDATAW icon) {
  if (action == NIM_MODIFY && (icon->uFlags & NIF_TIP) &&
      GetEnvironmentVariableW(L"IVORAIGE_TEST_RECORD_TIPS", nullptr, 0)) {
    std::ofstream log("tips.txt", std::ios::app | std::ios::binary);
    log << winrt::to_string(icon->szTip) << '\0';
    if (!log.flush()) ExitProcess(4);
  }
  return TRUE;
}

#define Shell_NotifyIconW recordTip
#include "../../tray/main.cpp"
