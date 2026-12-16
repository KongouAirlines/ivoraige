// SPDX-License-Identifier: MIT
// Observe only children of this newly installed entry. No machine-wide tracing.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <iostream>
#include <string>
#include <filesystem>

struct Preferences {
  std::wstring name;
  HKEY key{};
  bool create(const std::wstring& id) {
    name = L"Software\\ivoraige\\Tray\\" + id;
    DWORD disposition{}, view = 13 /* trayOnly */, host = 0;
    HKEY created{};
    if (RegCreateKeyExW(HKEY_CURRENT_USER, name.c_str(), 0, nullptr, REG_OPTION_VOLATILE,
                        KEY_SET_VALUE, nullptr, &created, &disposition)) return false;
    if (disposition != REG_CREATED_NEW_KEY) { RegCloseKey(created); return false; }
    key = created;
    return !RegSetKeyValueW(key, nullptr, L"StartupView", REG_DWORD, &view, sizeof(view)) &&
           !RegSetKeyValueW(key, nullptr, L"AutoHost", REG_DWORD, &host, sizeof(host));
  }
  ~Preferences() {
    if (key) {
      RegCloseKey(key);
      RegDeleteKeyW(HKEY_CURRENT_USER, name.c_str());
    }
  }
};

int wmain(int argc, wchar_t** argv) {
  if (argc != 4) return 2;
  const std::wstring id(argv[2]), mode(argv[3]);
  if (id.size() != 64 || id.find_first_not_of(L"0123456789abcdef") != id.npos) return 2;
  Preferences settings;
  if (!settings.create(id)) return 3;
  const auto job = CreateJobObjectW(nullptr, nullptr);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  const auto port = CreateIoCompletionPort(INVALID_HANDLE_VALUE, nullptr, 0, 1);
  JOBOBJECT_ASSOCIATE_COMPLETION_PORT assoc{job, port};
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) ||
      !SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, &assoc, sizeof(assoc))) return 4;
  STARTUPINFOW si{sizeof(si)};
  SECURITY_ATTRIBUTES inherit{sizeof(inherit), nullptr, TRUE};
  HANDLE out{}, err{};
  if (!CreatePipe(&out, &si.hStdOutput, &inherit, 0) || !CreatePipe(&err, &si.hStdError, &inherit, 0) ||
      !SetHandleInformation(out, HANDLE_FLAG_INHERIT, 0) || !SetHandleInformation(err, HANDLE_FLAG_INHERIT, 0)) return 11;
  si.hStdInput = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit, OPEN_EXISTING, 0, nullptr);
  si.dwFlags = STARTF_USESTDHANDLES;
  PROCESS_INFORMATION pi{};
  auto args = L"\"" + std::wstring(argv[1]) + L"\" --launch";
  const auto start = GetTickCount64();
  if (!CreateProcessW(argv[1], args.data(), nullptr, nullptr, TRUE, CREATE_SUSPENDED | CREATE_NO_WINDOW,
                      nullptr, nullptr, &si, &pi)) return 5;
  if (!AssignProcessToJobObject(job, pi.hProcess)) { TerminateProcess(pi.hProcess, 1); return 6; }
  CloseHandle(si.hStdInput);
  CloseHandle(si.hStdOutput);
  CloseHandle(si.hStdError);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  bool eof = false;
  const auto ended = [](HANDLE pipe) {
    DWORD available{};
    return !PeekNamedPipe(pipe, nullptr, 0, nullptr, &available, nullptr) && GetLastError() == ERROR_BROKEN_PIPE;
  };
  const auto title = L"ivoraige-" + id;
  HWND tray{};
  ULONGLONG visible = 0;
  bool refreshed = false, closing = false;
  DWORD events = 0;
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION stats{};
  while (GetTickCount64() - start < 200000) {
    DWORD event{};
    ULONG_PTR key{};
    OVERLAPPED* value{};
    if (GetQueuedCompletionStatus(port, &event, &key, &value, 10) && event == JOB_OBJECT_MSG_NEW_PROCESS) {
      ++events;
      const auto pid = static_cast<DWORD>(reinterpret_cast<ULONG_PTR>(value));
      HANDLE child = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
      wchar_t path[32768]{};
      DWORD length = ARRAYSIZE(path);
      std::cout << "child " << pid << " at " << GetTickCount64()-start << " ms ";
      if (child && QueryFullProcessImageNameW(child, 0, path, &length))
        std::cout << std::filesystem::path(path).filename().string();
      else std::cout << "(already exited)";
      std::cout << std::endl;
      if (child) CloseHandle(child);
    }
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &stats, sizeof(stats), nullptr)) return 7;
    if (!stats.ActiveProcesses) break;
    const auto now = GetTickCount64();
    if (!eof && WaitForSingleObject(pi.hProcess, 0) == WAIT_OBJECT_0 && ended(out) && ended(err)) {
      DWORD code{};
      if (!GetExitCodeProcess(pi.hProcess, &code) || code != 0) return 12;
      std::cout << "launcher exited 0 and both pipes reached EOF at " << now-start << " ms" << std::endl;
      eof = true;
    }
    if (!visible) {
      tray = FindWindowW(L"ivoraige.Tray", title.c_str());
      if (!tray) continue;
      NOTIFYICONIDENTIFIER icon{sizeof(icon), tray, 1, {}};
      RECT bounds{};
      DWORD_PTR flags{};
      if (FAILED(Shell_NotifyIconGetRect(&icon, &bounds)) ||
          !SendMessageTimeoutW(tray, WM_APP+7, 0, 0, SMTO_ABORTIFHUNG, 1000, &flags)) continue;
      if (!(flags & 8) || flags & 32) return 8;
      visible = now;
      std::cout << "responsive icon " << now-start << " ms" << std::endl;
    } else if (!refreshed && now-visible >= 5300) {
      PostMessageW(tray, WM_APP+1, 0, NIN_POPUPOPEN);
      refreshed = true;
    } else if (!closing && now-visible >= 6800 && (mode != L"boot" || stats.ActiveProcesses == 1)) {
      if (!eof || !IsWindow(tray)) return 13;
      PostMessageW(tray, WM_CLOSE, 0, 0);
      closing = true;
    }
  }
  std::cout << "total " << stats.TotalProcesses << ", elapsed " << GetTickCount64()-start << " ms\n";
  if (!closing || stats.ActiveProcesses || events != stats.TotalProcesses) return 9;
  return (mode == L"disabled" ? events == 2 : events > 2) ? 0 : 10;
}
