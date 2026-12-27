// SPDX-License-Identifier: MIT
// Same native menu path as tray-driver.cpp, without a compiler toolchain in the guest.
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;

public static class SetupJourney {
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32")] static extern IntPtr MonitorFromWindow(IntPtr window, int flags);
    [DllImport("user32", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string type, string name);
    [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32")] static extern bool PostMessage(IntPtr window, int message, IntPtr wp, IntPtr lp);
    [DllImport("user32")] static extern IntPtr SendMessageTimeout(IntPtr window, int message,
        IntPtr wp, IntPtr lp, int flags, int timeout, out IntPtr result);
    [DllImport("user32")] static extern int GetMenuState(IntPtr menu, int id, int flags);
    [DllImport("user32", CharSet = CharSet.Unicode)]
    static extern int GetMenuString(IntPtr menu, int id, StringBuilder text, int size, int flags);
    [StructLayout(LayoutKind.Sequential)]
    struct Icon { public int size; public IntPtr window; public int id; public Guid guid; }
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int left, top, right, bottom; }
    [DllImport("shell32")] static extern int Shell_NotifyIconGetRect(ref Icon icon, out Rect bounds);

    [DllImport("user32")] static extern IntPtr GetShellWindow();
    [DllImport("kernel32", SetLastError = true)]
    static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, int access, out IntPtr token);
    [DllImport("advapi32", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int size, out int needed);
    [DllImport("advapi32")] static extern IntPtr GetSidSubAuthority(IntPtr sid, int index);
    [DllImport("advapi32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool LookupPrivilegeValue(string system, string name, out long luid);

    public static int ShellPid() {
        int pid;
        if (GetWindowThreadProcessId(GetShellWindow(), out pid) == 0 || pid == 0)
            throw new InvalidOperationException("No interactive shell");
        return pid;
    }

    public sealed class TokenFacts {
        public int il;
        public bool sameUser, unsplit, adminEnabled, adminDenyOnly, otherPrivilegesEnabled;
        internal long logon;
        public bool SameLogon(TokenFacts other) { return logon == other.logon; }
    }

    static void QueryToken(IntPtr token, int kind, Action<IntPtr> read) {
        int size;
        GetTokenInformation(token, kind, IntPtr.Zero, 0, out size);
        if (size <= 0) throw new System.ComponentModel.Win32Exception();
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try {
            if (!GetTokenInformation(token, kind, buffer, size, out size))
                throw new System.ComponentModel.Win32Exception();
            read(buffer);
        } finally { Marshal.FreeHGlobal(buffer); }
    }

    // Read primary token data directly. A deny-only SID must not be confused
    // with enabled admin membership. No token handle, SID or logon ID is logged.
    public static TokenFacts InspectToken(int pid) {
        IntPtr process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        IntPtr token;
        try {
            if (!OpenProcessToken(process, 8, out token)) throw new System.ComponentModel.Win32Exception();
        } finally { CloseHandle(process); }
        try {
            var facts = new TokenFacts();
            using (var current = WindowsIdentity.GetCurrent(TokenAccessLevels.Query)) {
                QueryToken(token, 1, p => facts.sameUser = current.User.Equals(new SecurityIdentifier(Marshal.ReadIntPtr(p))));
            }
            QueryToken(token, 2, p => { // TOKEN_GROUPS, native pointer alignment
                for (int i = 0; i < Marshal.ReadInt32(p); i++) {
                    int offset = IntPtr.Size * (1 + 2 * i);
                    var group = new SecurityIdentifier(Marshal.ReadIntPtr(p, offset));
                    if (!group.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid)) continue;
                    int flags = Marshal.ReadInt32(p, offset + IntPtr.Size);
                    facts.adminEnabled = (flags & 4) != 0;
                    facts.adminDenyOnly = (flags & 16) != 0;
                }
            });
            QueryToken(token, 3, p => { // DISABLE_MAX_PRIVILEGE permits SeChangeNotifyPrivilege
                long traverse;
                if (!LookupPrivilegeValue(null, "SeChangeNotifyPrivilege", out traverse))
                    throw new System.ComponentModel.Win32Exception();
                for (int i = 0; i < Marshal.ReadInt32(p); i++) {
                    int offset = 4 + 12 * i; // LUID_AND_ATTRIBUTES
                    if ((Marshal.ReadInt32(p, offset + 8) & 2) != 0 && Marshal.ReadInt64(p, offset) != traverse)
                        facts.otherPrivilegesEnabled = true;
                }
            });
            QueryToken(token, 10, p => facts.logon = Marshal.ReadInt64(p, 8)); // TOKEN_STATISTICS.AuthenticationId
            QueryToken(token, 18, p => facts.unsplit = Marshal.ReadInt32(p) == 1); // TokenElevationTypeDefault
            QueryToken(token, 25, p => facts.il = Marshal.ReadInt32(GetSidSubAuthority(Marshal.ReadIntPtr(p), 0)));
            return facts;
        } finally { CloseHandle(token); }
    }

    public static bool Visible(IntPtr window) {
        return IsWindowVisible(window) && !IsIconic(window) && MonitorFromWindow(window, 0) != IntPtr.Zero;
    }

    static IntPtr Find(int pid, string type, string title = null) {
        IntPtr window = IntPtr.Zero;
        while ((window = FindWindowEx(IntPtr.Zero, window, type, title)) != IntPtr.Zero) {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner == pid) return window;
        }
        return IntPtr.Zero;
    }

    // Winit also owns a visible, untitled event target. Never send WM_CLOSE to it.
    public static bool BasicWindow(int pid, bool close) {
        foreach (var title in new[] { "ivoraige · 基础设置", "ivoraige · Basic settings" }) {
            var window = Find(pid, null, title);
            if (!Visible(window) || (GetWindowLong(window, -20) & 0x08000080) != 0) continue;
            return !close || PostMessage(window, 0x10, IntPtr.Zero, IntPtr.Zero);
        }
        return false;
    }

    static void Key(IntPtr window, int code) {
        PostMessage(window, 0x100, (IntPtr)code, (IntPtr)1);
        PostMessage(window, 0x101, (IntPtr)code, (IntPtr)1);
    }

    public static bool CloseToTray(int pid) {
        IntPtr tray = Find(pid, "ivoraige.Tray"), result;
        // Same per-domain preference message as the desktop. Enable close-to-tray.
        return tray != IntPtr.Zero &&
            SendMessageTimeout(tray, 0x8007, (IntPtr)16, (IntPtr)1, 2, 2000, out result) != IntPtr.Zero &&
            (result.ToInt64() & 128) != 0;
    }

    public static bool Hidden(IntPtr window) { return !IsWindowVisible(window); }
    public static bool OnTaskbar(IntPtr window) { return IsWindowVisible(window) && IsIconic(window); }

    public static string TrayOpen(int pid, bool hover, bool activate) {
        return TrayAction(pid, hover, activate, false);
    }

    public static string TrayManage(int pid) {
        return TrayAction(pid, false, true, true);
    }

    static string TrayAction(int pid, bool hover, bool activate, bool management) {
        IntPtr window = Find(pid, "ivoraige.Tray");
        if (window == IntPtr.Zero) return "missing";
        var icon = new Icon { size = Marshal.SizeOf(typeof(Icon)), window = window, id = 1 };
        Rect rect;
        if (Shell_NotifyIconGetRect(ref icon, out rect) < 0 || rect.right <= rect.left || rect.bottom <= rect.top)
            return "missing";
        if (hover) {
            // The real hover callback requests a fresh observation when the previous one is stale.
            if (!PostMessage(window, 0x8001, IntPtr.Zero, (IntPtr)0x406)) return "unknown"; // NIN_POPUPOPEN
            Thread.Sleep(350);
        }
        // Tray callback WM_APP+1, WM_CONTEXTMENU. Only message the tested process.
        if (!PostMessage(window, 0x8001, IntPtr.Zero, (IntPtr)0x7b)) return "unknown";
        bool submitted = false;
        try {
            const int refresh = 1, workbench = 3, manage = 23; // tray/main.cpp: Menu
            for (int attempt = 0; attempt < 60; attempt++) {
                Thread.Sleep(25);
                IntPtr popup = Find(pid, "#32768"), menu;
                if (popup == IntPtr.Zero) continue;
                // MN_GETHMENU
                if (SendMessageTimeout(popup, 0x1e1, IntPtr.Zero, IntPtr.Zero, 2, 500, out menu) == IntPtr.Zero)
                    return "unknown";
                if (menu == IntPtr.Zero) continue;
                int status = GetMenuState(menu, workbench, 0), update = GetMenuState(menu, refresh, 0);
                if (update == -1) return "unknown";
                if (status == -1) {
                    const int basicSettings = 22, byPosition = 0x400;
                    var line = new StringBuilder(128);
                    for (int pos = 0; pos < 10; ++pos) {
                        GetMenuString(menu, pos, line, line.Capacity, byPosition);
                        if (line.ToString().Contains("桌面工作台文件缺失")) return "repair";
                    }
                    return GetMenuState(menu, basicSettings, 0) != -1 ? "basic" : "unknown";
                }
                var label = new StringBuilder(100);
                GetMenuString(menu, workbench, label, label.Capacity, 0);
                if (label.ToString() != "打开工作台" && label.ToString() != "用桌面打开") return "missing";
                if ((status & 3) != 0) return (update & 3) != 0 ? "busy" : "disabled";
                if (management) {
                    GetMenuString(menu, manage, label, label.Capacity, 0);
                    if (label.ToString() != "修改或修复安装…" || (GetMenuState(menu, manage, 0) & 3) != 0) return "missing";
                }
                if (!activate) return "available";
                Key(window, 0x24); // Home
                for (int step = 0; step < 32; step++) {
                    Thread.Sleep(30);
                    int state = GetMenuState(menu, management ? manage : workbench, 0);
                    if (state == -1) return "unknown";
                    if ((state & 0x80) != 0) { // MF_HILITE
                        Key(window, 0x0d);
                        submitted = true;
                        return "available";
                    }
                    Key(window, 0x28); // Down
                }
                return "unknown";
            }
            return "unknown";
        } finally {
            if (!submitted) {
                PostMessage(window, 0x1f, IntPtr.Zero, IntPtr.Zero); // WM_CANCELMODE
                for (int i = 0; i < 20 && Find(pid, "#32768") != IntPtr.Zero; i++) Thread.Sleep(25);
            }
        }
    }
}
