// SPDX-License-Identifier: MIT
// Test executable only. Exercise exactly the observer, menu decision and
// child/pipe path without injecting desktop input or adding a control verb
// to the shipped tray.
#include "../../tray/main.cpp"
#include <iostream>

int wmain(int argc, wchar_t** argv) {
  using namespace ivoraige::tray;
  if (argc == 2 && std::wstring_view(argv[1]) == L"--tray-state") {
    std::cout << winrt::to_string(ivoraige::observer::environment(L"IVORAIGE_TEST_CURRENT")) << std::endl;
    return 0;
  }
  // A copy of this console fixture stands in for the wizard. Its exit
  // status confirms the exact argument count and installation scope.
  if (argc == 2 && std::filesystem::path(argv[0]).filename() == L"ivoraige-setup.exe") {
    if (std::wstring_view(argv[1]) == L"/CURRENTUSER") return 31;
    if (std::wstring_view(argv[1]) == L"/ALLUSERS") return 32;
  }
  if (argc != 6) return 2;
  Tray tray;
  tray.node = argv[1];
  tray.bridge = argv[2];
  tray.dataDir = argv[3];
  const std::wstring action = argv[4], expected = argv[5];
  if (action == L"maintenance") {
    tray.launcher = argv[1];
    std::string line;
    std::getline(std::cin, line);
    if (!applyReceipt(tray, std::wstring(line.begin(), line.end()))) return expected == L"invalid" ? 0 : 3;
    Handle process(launchMaintenance(tray));
    if (!process.value) return expected == L"missing" ? 0 : 4;
    DWORD code = 0;
    if (WaitForSingleObject(process.value, 5000) != WAIT_OBJECT_0 ||
        !GetExitCodeProcess(process.value, &code)) return 5;
    return (expected == L"user" && code == 31) || (expected == L"machine" && code == 32) ? 0 : 6;
  }
  if (action == L"login-link") {
    // All paths supplied by the test stay in its own temporary directory.
    tray.installId = L"installed";
    tray.launcher = tray.node;
    tray.startup = tray.bridge;
    if (expected == L"foreign") {
      return !loginEnabled(tray) && !loginLink(tray, LoginAction::enable) &&
             loginLink(tray, LoginAction::disable) && !loginLink(tray, LoginAction::toggle) ? 0 : 1;
    }
    if (!loginLink(tray, LoginAction::disable) || !loginLink(tray, LoginAction::enable) ||
        !loginLink(tray, LoginAction::enable) || !loginEnabled(tray)) return 2;
    for (bool differentTarget : {true, false}) {
      Tray other;
      other.installId = L"other";
      other.startup = tray.startup;
      other.launcher = tray.launcher + (differentTarget ? L".other" : L"");
      other.dataDir = tray.dataDir + (differentTarget ? L"" : L".other");
      if (loginEnabled(other) || loginLink(other, LoginAction::enable) ||
          !loginLink(other, LoginAction::disable) || !loginEnabled(tray)) return 3;
    }
    return loginLink(tray, LoginAction::disable) && !loginEnabled(tray) &&
           loginLink(tray, LoginAction::disable) ? 0 : 4;
  }
  if (action == L"acknowledge") {
    tray.acknowledge = true;
    registered(tray);
    return tray.acknowledge ? 4 : 0;
  }
  if (action == L"before-watch") {
    tray.launcher = argv[0];
    std::string snapshot;
    std::getline(std::cin, snapshot);
    if (!applyReceipt(tray, std::wstring(snapshot.begin(), snapshot.end())) || !basicOnly(tray)) return 4;
    tray.basicProcess = std::make_shared<Handle>();
    ReceiptWatch watch;
    if (!watch.start(tray) || !tray.receiptChanged || tray.revision != expected ||
        tray.basicProcess || basicOnly(tray) || !hasDesktop(tray)) return 5;
    return 0;
  }
  if (action == L"receipt") {
    tray.launcher = argv[1];
    for (std::string line; std::getline(std::cin, line);) {
      if (!applyReceipt(tray, std::wstring(line.begin(), line.end()))) {
        std::cout << "rejected\n";
        continue;
      }
      const auto app = ivoraige::observer::environment(L"IVORAIGE_APP_ROOT");
      const auto revision = ivoraige::observer::environment(L"IVORAIGE_INSTALL_REVISION");
      const auto state = ivoraige::observer::environment(L"IVORAIGE_INSTALL_STATE");
      const auto folder = std::filesystem::path(app);
      if (tray.revision != revision || winrt::to_string(state) != line ||
          tray.bridge != (folder / L"tray" / L"bridge.mjs").wstring() ||
          tray.node != (folder.parent_path() / L"runtime" / L"node.exe").wstring()) return 4;
      std::cout << winrt::to_string(revision) << " " << folder.parent_path().filename().string()
                << (tray.webInstalled ? " web" : tray.webSelected ? " repair-web" : "")
                << (hasDesktop(tray) ? " desktop" : tray.desktopSelected ? " repair-desktop" : "")
                << (basicOnly(tray) ? " basic" : "") << "\n";
    }
    for (auto code : {"window-ready", "window-failed", "window-timeout", "host-permissions",
                      "webview-missing", "window-cancelled", "browser-failed", "entry-removed",
                      "repair-desktop", "repair-web", "opening-web"})
      if (!launchResult(code)) return 5;
    return 0;
  }
  if (action == L"assets") {
    tray.webInstalled = webAssetsReady(std::filesystem::path(tray.bridge).parent_path().parent_path() / L"dist");
    std::cout << (preferred(tray) == web ? "web" : "tray") << std::endl;
    return 0;
  }
  if (action == L"watch") {
    // Keep the same authenticated handle across refreshes. No HWND, menu,
    // notification area, desktop or browser is created by this fixture.
    for (std::string line; std::getline(std::cin, line);) {
      if (line == "refresh") {
        Completion current{ refresh, {}, {} };
        current.output = ivoraige::observer::observe(tray.dataDir, nullptr, &current.owner, &tray.witnessed);
        const auto state = applyObservation(tray, current);
        std::cout << state << (tray.canStart ? " start" : "") << (tray.canOpen ? " open" : "")
                  << (tray.canCheckStart ? " check" : "")
                  << (tray.canStop ? " stop" : "") << (tray.mcp >= 0 ? " mcp" : "")
                  << (tray.absent ? " absent" : "") << std::endl;
      } else if (line == "check" && tray.canCheckStart && tray.retired.empty()) {
        std::cout << explicitAction(tray, start, L"start") << std::endl;
      } else if (line == "recover" && tray.canStart && !tray.retired.empty()) {
        std::cout << explicitAction(tray, start, L"start") << std::endl;
      } else if (line == "workbench" && tray.canOpen && !tray.retired.empty()) {
        std::cout << explicitAction(tray, workbench, L"workbench") << std::endl;
      } else return 3;
    }
    return 0;
  }
  Completion sample{ refresh, {}, {} };
  sample.output = ivoraige::observer::observe(tray.dataDir, nullptr, &sample.owner);
  const auto state = applyObservation(tray, sample);
  if (action == L"start" && state == "absent" && expected.empty()) {
    if (tray.canStop || mcpCommand(tray, mcpOn) || mcpCommand(tray, mcpOff)) return 3;
    std::cout << callBridge(tray, L"start") << '\n';
    return 0;
  }
  if (state != "ready" || tray.generation != expected || !tray.canStop) {
    std::cout << "unavailable\n";
    return 0;
  }
  if (action == L"stop") {
    std::cout << callBridge(tray, L"stop") << '\n';
    return 0;
  }
  if (action != L"mcp-on" && action != L"mcp-off") return 2;
  const auto item = action == L"mcp-on" ? mcpOn : mcpOff;
  const auto command = mcpCommand(tray, item);
  if (!command) {
    std::cout << "disabled\n";
    return 0;
  }
  if (mcpCommand(tray, item == mcpOn ? mcpOff : mcpOn)) return 4;
  Completion changed{ item, callBridge(tray, command), {} };
  const auto readback = applyObservation(tray, changed);
  if (readback != "ready" || tray.canStop || mcpCommand(tray, mcpOn) || mcpCommand(tray, mcpOff)) return 5;
  // Reject an extra field and a retired reply even when the pipe is valid.
  if (applyObservation(tray, sample) != "ready") return 6;
  const auto good = changed.output;
  changed.output += " extra";
  if (applyObservation(tray, changed) != "unknown") return 7;
  if (applyObservation(tray, sample) != "ready") return 8;
  changed.output = good;
  tray.generation.front() = tray.generation.front() == L'a' ? L'b' : L'a';
  if (applyObservation(tray, changed) != "changed") return 9;
  std::cout << good << '\n';
  return 0;
}
