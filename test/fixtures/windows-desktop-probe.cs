// Test-only controller. The public command launches the desktop directly.
// Address only the reported process running this test's private executable.
using System;
using System.Diagnostics;
using System.IO;

class WindowsDesktopProbe {
    static int Main(string[] args) {
        int pid;
        if (args.Length != 2 || !Int32.TryParse(args[0], out pid) || pid <= 0 ||
            !Path.IsPathRooted(args[1])) return 2;
        using (var desktop = Process.GetProcessById(pid)) {
            // Pin the process before checking its image and closing its window.
            if (desktop.Handle == IntPtr.Zero || desktop.HasExited ||
                !String.Equals(desktop.MainModule.FileName, Path.GetFullPath(args[1]),
                    StringComparison.OrdinalIgnoreCase)) return 3;
            try {
                if (!desktop.CloseMainWindow() || !desktop.WaitForExit(15000)) return 4;
                return desktop.ExitCode;
            } finally {
                // Failed-run cleanup is confined to the verified fixture.
                if (!desktop.HasExited) { desktop.Kill(); desktop.WaitForExit(5000); }
            }
        }
    }
}
