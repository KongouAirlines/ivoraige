// Test-only launcher. Keep a handle to this fixture's own window process so
// that a normal WM_CLOSE can be tested without screen input or PID searches.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;

class WindowsDesktopProbe {
    static int Main(string[] args) {
        string binary = Environment.GetEnvironmentVariable("IVORAIGE_TEST_DESKTOP_EXECUTABLE");
        if (String.IsNullOrEmpty(binary) || !Path.IsPathRooted(binary) ||
            args.Length < 2 || args.Length > 3 ||
            (args.Length == 3 && args[0] != "--settings") || args[args.Length - 2] != "--data-dir") return 2;
        string directory = args.Last();
        if (!Path.IsPathRooted(directory) || directory.Contains("\"") || directory.EndsWith("\\")) return 2;
        var start = new ProcessStartInfo(binary, (args.Length == 3 ? "--settings " : "") +
            "--data-dir \"" + directory + "\"") {
            UseShellExecute = false, RedirectStandardInput = true
        };
        using (var desktop = Process.Start(start)) {
            try {
                desktop.StandardInput.Close();
                if (Console.ReadLine() != "close" || desktop.HasExited) return 3;
                desktop.Refresh();
                if (!desktop.CloseMainWindow() || !desktop.WaitForExit(15000)) return 4;
                return desktop.ExitCode;
            } finally {
                // Failed-run cleanup is confined to the process we started.
                if (!desktop.HasExited) { desktop.Kill(); desktop.WaitForExit(5000); }
            }
        }
    }
}
