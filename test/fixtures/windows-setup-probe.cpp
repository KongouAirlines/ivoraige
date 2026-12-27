// Disposable Windows installer fixture. Launch the private runtime, never one on PATH.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <cstdio>
#include <string>
#include <vector>

static bool nonempty(const std::wstring& path) {
    WIN32_FILE_ATTRIBUTE_DATA info{};
    return GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &info)
        && (info.nFileSizeHigh || info.nFileSizeLow);
}

static DWORD runNode(const std::wstring& dir) {
    const auto node = dir + L"runtime\\node.exe";
    auto cmd = L"\"" + node + L"\" -e \"process.exit(process.versions.node==='26.15.1'?0:9)\"";
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION child{};
    if (!CreateProcessW(node.c_str(), cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                        nullptr, dir.c_str(), &startup, &child)) return 99;
    DWORD status = 99;
    if (WaitForSingleObject(child.hProcess, 12000) == WAIT_OBJECT_0)
        GetExitCodeProcess(child.hProcess, &status);
    CloseHandle(child.hThread);
    CloseHandle(child.hProcess);
    return status;
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, LPWSTR, int) {
    int argc = 0;
    auto argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!argv) return 10;
    const std::wstring output = argc == 2 ? argv[1] : L"";
    LocalFree(argv);
    if (output.empty()) return 10;

    wchar_t self[4096]{};
    const DWORD n = GetModuleFileNameW(nullptr, self, 4096);
    if (!n || n >= 4096) return 11;
    const std::wstring path(self);
    const auto dir = path.substr(0, path.find_last_of(L'\\') + 1);

    HANDLE token = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 12;
    TOKEN_ELEVATION elevation{};
    DWORD len = 0;
    const bool queried = GetTokenInformation(token, TokenElevation, &elevation, sizeof(elevation), &len) != 0;
    GetTokenInformation(token, TokenIntegrityLevel, nullptr, 0, &len);
    std::vector<BYTE> label(len);
    const bool labelled = GetTokenInformation(token, TokenIntegrityLevel, label.data(), len, &len) != 0;
    CloseHandle(token);
    if (!queried || !labelled) return 13;
    const auto sid = reinterpret_cast<PTOKEN_MANDATORY_LABEL>(label.data())->Label.Sid;
    const DWORD integrity = *GetSidSubAuthority(sid, *GetSidSubAuthorityCount(sid) - 1);

    const auto code = runNode(dir);
    const auto web = dir + L"app\\web\\";
    const bool pages = nonempty(web + L"index.html") && nonempty(web + L"app.js") && nonempty(web + L"app.css");
    const auto file = CreateFileW(output.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) return 15;
    char json[200];
    const int count = sprintf_s(json, "{\"elevated\":%lu,\"integrity\":%lu,\"node\":%lu,\"web\":%s}",
                                elevation.TokenIsElevated, integrity, code, pages ? "true" : "false");
    DWORD written = 0;
    const bool ok = count > 0 && WriteFile(file, json, DWORD(count), &written, nullptr);
    CloseHandle(file);
    return ok && written == DWORD(count) ? int(code) : 16;
}
