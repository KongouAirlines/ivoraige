# SPDX-License-Identifier: MIT
# Dot-source only from the offline WDAG setup journeys. $Setup and $Language
# identify the installer and its UI. Each caller owns its result and stages.
using namespace System.Windows.Automation

if ([Environment]::UserName -ne 'WDAGUtilityAccount' -or
    ([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.NetworkInterfaceType -ne 'Loopback' -and $_.OperationalStatus -eq 'Up'
    })) { throw 'An offline Windows Sandbox guest is required' }
if ($Setup -notmatch '^[A-Z]:\\.+\.exe$' -or !(Test-Path -LiteralPath $Setup -PathType Leaf)) {
    throw 'Expected a local installer EXE'
}
. (Join-Path $PSScriptRoot 'windows-workbench.ps1')

$install = Join-Path $env:LOCALAPPDATA 'Programs\ivoraige'
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'ivoraige.lnk'
$shortcut = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ivoraige.lnk'
$registration = 'HKCU:\Software\ivoraige\Install'
$arp = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ivoraige_is1'

# Scope and navigation captions come from Default.isl / ChineseSimplified.isl.
# Other labels must match the visible product text in installer/windows/setup.iss.
if ($Language -eq 'zh') {
    $labels = @{
        user = '仅为我安装（推荐）'; machine = '为所有用户安装'
        Next = '下一步'; Back = '上一步'; Install = '安装'; Finish = '完成'
        scope = '安装范围　仅当前用户'; sizes = '需下载 ([\d.,]+) MiB.+程序占用 ([\d.,]+) MiB'
        base = '基础程序和命令行工具'; desktop = '桌面工作台'; web = 'Web 工作台（在浏览器中打开）'
        tray = '系统托盘图标与后台管理'; start = '添加到开始菜单'; icon = '创建桌面快捷方式'
        path = '将 ivoraige 命令加入 PATH（新开的终端生效）'; login = '我登录 Windows 时启动托盘'
        runtime = '如有需要，安装 Microsoft Edge WebView2 运行时'; open = '启动 ivoraige'
    }
} else {
    $labels = @{
        user = 'Install for me only (recommended)'; machine = 'Install for all users'
        Next = 'Next'; Back = 'Back'; Install = 'Install'; Finish = 'Finish'
        scope = 'Install for Current user'; sizes = 'Download ([\d.,]+) MiB.+Installed size ([\d.,]+) MiB'
        base = 'Core and command-line tools'; desktop = 'Desktop workbench'; web = 'Web workbench in your browser'
        tray = 'System tray icon and background controls'; start = 'Add to the Start menu'; icon = 'Create a desktop shortcut'
        path = 'Add the ivoraige command to PATH for new terminals'; login = 'Start the tray when I sign in'
        runtime = 'Install Microsoft Edge WebView2 Runtime if needed'; open = 'Open ivoraige'
    }
}

function Record-Stage($name) {
    $report.stage = $name
    $report.stages[$name] = $timer.ElapsedMilliseconds
    [IO.File]::WriteAllText($output, ($report | ConvertTo-Json -Depth 4))
}

function Assert-Clean {
    foreach ($path in $install, $registration, $arp, $menu, $shortcut) {
        if (Test-Path -LiteralPath $path) { throw 'Found install effects before confirmation' }
    }
}

# Inno exposes the checked state through MSAA. Its owner-drawn checkboxes do
# not implement accDoDefaultAction. Send Space only to the identified list.
function Initialize-WizardControls {
    Add-Type -ReferencedAssemblies Accessibility, System.Drawing -TypeDefinition @'
using System;
using System.Text;
using System.Drawing;
using System.Runtime.InteropServices;
using Accessibility;

public static class WizardControls {
    delegate bool Callback(IntPtr handle, IntPtr data);
    [DllImport("user32")] static extern bool EnumChildWindows(IntPtr root, Callback callback, IntPtr data);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32", CharSet=CharSet.Unicode)]
    static extern int GetClassName(IntPtr handle, StringBuilder name, int count);
    [DllImport("user32", CharSet=CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr handle, int msg, int wp, StringBuilder lp,
        int flags, int timeout, out IntPtr result);
    [DllImport("user32")] static extern bool PostMessage(IntPtr handle, int msg, int wp, int lp);
    [DllImport("oleacc")] static extern int AccessibleObjectFromWindow(IntPtr handle, uint id,
        ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IAccessible obj);

    [DllImport("user32")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] public static extern int GetDpiForWindow(IntPtr window);
    [DllImport("user32")] static extern bool SetPhysicalCursorPos(int x, int y);
    [DllImport("user32")] static extern void mouse_event(int flags, int x, int y, int data, UIntPtr extra);
    [DllImport("user32")] static extern bool GetClientRect(IntPtr window, out Rectangle bounds);
    [DllImport("user32")] static extern int MapWindowPoints(IntPtr from, IntPtr to, ref Point origin, int count);
    [DllImport("user32")] static extern bool PrintWindow(IntPtr window, IntPtr dc, int flags);

    public static void DoubleClick(int x, int y) {
        if (!SetPhysicalCursorPos(x, y)) throw new Exception("Guest cursor unavailable");
        for (int i = 0; i < 2; i++) {
            mouse_event(2, 0, 0, 0, UIntPtr.Zero);
            mouse_event(4, 0, 0, 0, UIntPtr.Zero);
        }
    }

    // Detect the repeated narrow boxes seen in the Chinese component labels.
    // Require five identical spans with an edge across several consecutive rows.
    // This tests the original rendering failure, not the meaning of every glyph.
    static bool RepeatedBoxes(Bitmap image, Rectangle list, int dpi) {
        int streak = 0, ink = 0;
        var row = new byte[list.Width];
        for (int y = list.Top; y < list.Bottom; y++) {
            for (int x = 0; x < row.Length; x++) row[x] = image.GetPixel(list.Left + x, y).G;
            int edges = 0;
            bool boxes = false;
            for (int x = 0; !boxes && x + 1 < row.Length; x++) {
                if (Math.Abs(row[x] - row[x + 1]) < 50) continue;
                edges++;
                for (int span = 3; span <= dpi / 8 && x + 5 * span <= row.Length; span++) {
                    int i = 0;
                    while (i < 4 * span && row[x + i] == row[x + span + i]) i++;
                    if (i == 4 * span) { boxes = true; break; }
                }
            }
            if (edges >= 12) ink++;
            streak = boxes ? streak + 1 : 0;
            if (streak >= Math.Max(3, dpi / 24)) return true;
        }
        if (ink < dpi / 8) throw new Exception("No readable component list captured");
        return false;
    }

    // UIA must initialize in the default DPI context. Use physical pixels only
    // while rendering the wizard's own client area, never the desktop.
    public static bool Capture(IntPtr window, string file, IntPtr list) {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (previous == IntPtr.Zero) throw new Exception("Cannot use physical pixels");
        try {
            Rectangle bounds;
            if (!IsWindowVisible(window) || !GetClientRect(window, out bounds)) throw new Exception("Missing wizard");
            using (var image = new Bitmap(bounds.Width, bounds.Height)) {
                using (var graphics = Graphics.FromImage(image)) {
                    var dc = graphics.GetHdc();
                    try {
                        if (!PrintWindow(window, dc, 3)) throw new Exception("Cannot print wizard");
                    } finally { graphics.ReleaseHdc(dc); }
                }
                if (!String.IsNullOrEmpty(file)) image.Save(file, System.Drawing.Imaging.ImageFormat.Png);
                if (list == IntPtr.Zero) return false;
                Rectangle area;
                var origin = new Point();
                if (!GetClientRect(list, out area) || MapWindowPoints(list, window, ref origin, 1) == 0)
                    throw new Exception("Missing component bounds");
                area.Offset(origin);
                if (!bounds.Contains(area)) throw new Exception("Component list outside wizard");
                return RepeatedBoxes(image, area, GetDpiForWindow(window));
            }
        } finally { SetThreadDpiAwarenessContext(previous); }
    }

    public static void Click(IntPtr handle) {
        if (!IsWindowVisible(handle) || !PostMessage(handle, 0xf5, 0, 0)) // BM_CLICK
            throw new Exception("Cannot activate button");
    }

    public static IntPtr VisibleChild(IntPtr root, string type) {
        IntPtr found = IntPtr.Zero;
        var name = new StringBuilder(80);
        EnumChildWindows(root, delegate(IntPtr handle, IntPtr data) {
            if (IsWindowVisible(handle) && GetClassName(handle, name, name.Capacity) > 0 &&
                name.ToString() == type) { found = handle; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static string Read(IntPtr handle) {
        var text = new StringBuilder(4096);
        IntPtr result;
        if (SendMessageTimeout(handle, 0x0d, text.Capacity, text, 2, 1500, out result) == IntPtr.Zero)
            throw new Exception("No control text");
        return text.ToString();
    }

    public static int State(IntPtr list, string caption, bool toggle) {
        Guid iid = typeof(IAccessible).GUID;
        IAccessible items;
        Marshal.ThrowExceptionForHR(AccessibleObjectFromWindow(list, 0xfffffffc, ref iid, out items));
        for (int i = 1; i <= items.accChildCount; ++i) {
            if (items.get_accName(i) != caption) continue;
            int state = (int)items.get_accState(i);
            if (toggle && ((state & 1) != 0 || !PostMessage(list, 0x186, i - 1, 0) ||
                !PostMessage(list, 0x100, 32, 1) || !PostMessage(list, 0x101, 32, 1)))
                throw new Exception("Cannot toggle option");
            return (state & 16) != 0 ? 1 : 0;
        }
        return -1;
    }
}
'@
}

function Get-SetupWindow($class) {
    $filter = [PropertyCondition]::new([AutomationElement]::ClassNameProperty, $class)
    foreach ($win in [AutomationElement]::RootElement.FindAll([TreeScope]::Children, $filter)) {
        $info = $win.Current
        if ($info.IsOffscreen -or !$info.IsEnabled) { continue }
        $owner = Get-Process -Id $info.ProcessId -ErrorAction SilentlyContinue
        if ($owner -and ($owner.Id -eq $loader.Id -or
            ($owner.StartTime -ge $started -and $owner.Path -match '\\is-[^\\]+\.tmp\\[^\\]+\.tmp$'))) {
            return $win
        }
    }
}

function Get-Button($window, $caption) {
    if (!$window) { return }
    # The native scope command links can surface as panes after Explorer has initialized UIA.
    $buttons = [OrCondition]::new(
        [PropertyCondition]::new([AutomationElement]::ClassNameProperty, 'CCCommandLink'),
        [PropertyCondition]::new([AutomationElement]::ControlTypeProperty, [ControlType]::Button),
        [PropertyCondition]::new([AutomationElement]::ClassNameProperty, 'TNewButton'))
    foreach ($button in $window.FindAll([TreeScope]::Descendants, $buttons)) {
        $info = $button.Current
        if (!$info.IsOffscreen -and $info.IsEnabled -and ($info.Name -replace '\(&?[A-Z]\)|[&<>]', '').Trim() -eq $caption) {
            return $button
        }
    }
}

function Press-Button($button) {
    # A synchronous Invoke can block behind a modal failure or consent dialog.
    $native = $button.Current.NativeWindowHandle
    if ($native -and $button.Current.ClassName -in 'CCCommandLink', 'TNewButton', 'Button') {
        [WizardControls]::Click([IntPtr]$native)
    } else { Invoke-Control $button }
}

function Press($caption) {
    $button = Wait-For 10 { Get-Button $wizard $labels[$caption] }
    if (!$button) { throw "Missing button $caption" }
    Press-Button $button
}

function Read-Visible($type) {
    $control = [WizardControls]::VisibleChild($handle, $type)
    if ($control -ne [IntPtr]::Zero) { return [WizardControls]::Read($control) }
}

function Wait-List($caption, $seconds = 10) {
    $list = Wait-For $seconds {
        $item = [WizardControls]::VisibleChild($handle, 'TNewCheckListBox')
        if ($item -ne [IntPtr]::Zero -and [WizardControls]::State($item, $caption, $false) -ge 0) {
            return $item
        }
    }
    if (!$list) { throw "Missing list for $caption" }
    return $list
}

function Assert-Option($caption, $expected, [switch]$toggle) {
    $before = [WizardControls]::State($list, $caption, $false)
    if ($before -ne $expected) { throw "Unexpected state for $caption" }
    if ($toggle) {
        $null = [WizardControls]::State($list, $caption, $true)
        if (!(Wait-For 4 { [WizardControls]::State($list, $caption, $false) -eq (1 - $expected) })) {
            throw "Could not toggle $caption"
        }
    }
}

function Get-InstalledProcesses {
    Get-Process -Name ivoraige, ivoraige-desktop, ivoraige-settings, ivoraige-tray, node -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith("$install\", [StringComparison]::OrdinalIgnoreCase) }
}
