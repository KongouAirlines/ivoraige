// Test-only controller. The public command launches the desktop directly.
// Address only the reported process running this test's private executable.
using System;
using System.Diagnostics;
using System.IO;

using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

class WindowsDesktopProbe {
    delegate bool Visitor(IntPtr window, IntPtr context);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, IntPtr context);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);

    static int CloseSettings(Process desktop) {
        IntPtr selected = IntPtr.Zero;
        EnumWindows(delegate(IntPtr window, IntPtr context) {
            int pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid != desktop.Id) return true;
            var title = new StringBuilder(128);
            GetWindowText(window, title, title.Capacity);
            if (title.ToString() == "ivoraige Settings" || title.ToString() == "ivoraige \u8bbe\u7f6e")
                selected = window;
            return true;
        }, IntPtr.Zero);
        if (selected == IntPtr.Zero || !PostMessage(selected, 0x10, IntPtr.Zero, IntPtr.Zero)) return 5;
        for (int i = 0; i < 150 && IsWindow(selected); i++) Thread.Sleep(100);
        return IsWindow(selected) || desktop.HasExited ? 6 : 0;
    }

    static int Main(string[] args) {
        int pid;
        if ((args.Length != 2 && !(args.Length == 3 && args[2] == "settings")) || !Int32.TryParse(args[0], out pid) || pid <= 0 ||
            !Path.IsPathRooted(args[1])) return 2;
        using (var desktop = Process.GetProcessById(pid)) {
            // Pin the process before checking its image and closing its window.
            if (desktop.Handle == IntPtr.Zero || desktop.HasExited ||
                !String.Equals(desktop.MainModule.FileName, Path.GetFullPath(args[1]),
                    StringComparison.OrdinalIgnoreCase)) return 3;
            if (args.Length == 3) return CloseSettings(desktop);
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
