# SPDX-License-Identifier: MIT
# Actual public EXE, visible wizard and installed workbench. Run only in a
# clean Windows Sandbox with networking disabled. Never accept runtime terms.
using namespace System.Windows.Automation
param(
    [Parameter(Mandatory)][string]$Setup,
    [Parameter(Mandatory)][string]$Results,
    [ValidateSet('en', 'zh')][string]$Language = 'en',
    [switch]$NoLaunch,
    [switch]$TestSignIn
)

$ErrorActionPreference = 'Stop'
if ($TestSignIn -and !$NoLaunch) { throw 'Test sign-in separately after clearing Open' }
if ([Environment]::UserName -ne 'WDAGUtilityAccount' -or
    ([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.NetworkInterfaceType -ne 'Loopback' -and $_.OperationalStatus -eq 'Up'
    })) { throw 'An offline Windows Sandbox guest is required' }
if ($Setup -notmatch '^[A-Z]:\\.+\.exe$' -or !(Test-Path -LiteralPath $Setup -PathType Leaf)) {
    throw 'Expected a local installer EXE'
}
. (Join-Path $PSScriptRoot 'windows-workbench.ps1')
$output = Join-Path $Results 'first.json'
if (Test-Path -LiteralPath $output) { throw 'Use a fresh results folder' }
$null = [IO.Directory]::CreateDirectory($Results)
$report = [ordered]@{ stage = 'start'; success = $false; language = $Language; launch = !$NoLaunch; stages = [ordered]@{} }
$timer = [Diagnostics.Stopwatch]::StartNew()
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
    Add-Type -ReferencedAssemblies Accessibility -TypeDefinition @'
using System;
using System.Text;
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
    $buttons = [OrCondition]::new(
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
    if ($native -and $button.Current.ClassName -in 'TNewButton', 'Button') {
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

function Read-Summary([bool]$gui) {
    $memo = Wait-For 10 { Read-Visible 'TNewMemo' }
    if (!$memo -or !$memo.Contains($install) -or !$memo.Contains($labels.scope) -or
        !$memo.Contains($labels.base) -or $memo.Contains($labels.web) -or
        $memo.Contains($labels.desktop) -ne $gui -or $memo.Contains($labels.tray) -ne $gui -or
        $memo.Contains($labels.start) -ne $gui -or $memo.Contains($labels.icon) -ne $gui -or
        $memo -notmatch $labels.sizes) { throw 'Wrong confirmation details' }
    $sizes = @{ downloadMiB = $Matches[1]; installedMiB = $Matches[2] }
    Assert-Clean
    return $sizes
}

function Assert-LaunchToken($role, $process) {
    $facts = [SetupJourney]::InspectToken($process.Id)
    $sameLogon = $facts.SameLogon($explorer)
    $sample = [ordered]@{
        il = $facts.il; sameUser = $facts.sameUser; sameShellLogon = $sameLogon
        adminEnabled = $facts.adminEnabled; adminDenyOnly = $facts.adminDenyOnly
        unsplit = $facts.unsplit; otherPrivilegesEnabled = $facts.otherPrivilegesEnabled
    }
    if ($role -eq 'node') { $report.tokens.node += $sample } else { $report.tokens[$role] = $sample }
    if (!$facts.sameUser -or $facts.adminEnabled) { throw "Unexpected account or admin rights in $role" }
    if ($facts.il -ge 8192 -and $facts.il -lt 12288) { return }
    # An unsplit high-integrity shell can require the same IL for icon registration.
    if ($facts.il -ne 12288 -or $explorer.il -ne 12288 -or !$explorer.unsplit -or !$sameLogon -or
        !$facts.unsplit -or !$facts.adminDenyOnly -or $facts.otherPrivilegesEnabled) {
        throw "Unexpected integrity or privileges in $role"
    }
}

function Get-InstalledProcesses {
    Get-Process -Name ivoraige, ivoraige-desktop, ivoraige-settings, ivoraige-tray, node -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith("$install\", [StringComparison]::OrdinalIgnoreCase) }
}

try {
    Record-Stage 'clean'
    Assert-Clean
    if ((Test-Path 'HKLM:\Software\ivoraige\Install') -or (Test-Path "$env:LOCALAPPDATA\ivoraige") -or
        $env:IVORAIGE_DATA_DIR) { throw 'Use a clean guest' }
    Initialize-WizardControls
    Record-Stage 'scope'
    $started = Get-Date
    $loader = Start-Process -FilePath $Setup -ArgumentList "/LANG=$Language" -PassThru
    $scope = Wait-For 45 {
        $dialog = Get-SetupWindow '#32770'
        if (!$dialog) { $dialog = Get-SetupWindow 'TTaskDialogForm' }
        if (Get-Button $dialog $labels.machine) { Get-Button $dialog $labels.user }
    }
    if (!$scope) { throw 'Current user was not recommended' }
    Press-Button $scope
    Record-Stage 'destination'
    $wizard = Wait-For 15 { Get-SetupWindow 'TWizardForm' }
    if (!$wizard) { throw 'Missing wizard' }
    $handle = [IntPtr]$wizard.Current.NativeWindowHandle
    $ui = Get-Process -Id $wizard.Current.ProcessId
    $null = $ui.Handle # Keep the exit timestamp available after a fast Finish.
    if (!(Wait-For 8 { (Read-Visible 'TNewPathEdit') -eq $install })) { throw 'Unexpected default install location' }
    Assert-Clean
    Press 'Next'

    Record-Stage 'defaults'
    $list = Wait-List $labels.desktop
    Assert-Option $labels.desktop 1
    Assert-Option $labels.web 0
    Assert-Option $labels.tray 1
    Press 'Next'
    $list = Wait-List $labels.start
    Assert-Option $labels.start 1
    Assert-Option $labels.path 0
    Assert-Option $labels.login 0
    Assert-Option $labels.icon 0 -toggle
    Press 'Next'
    $report.defaults = Read-Summary $true

    Record-Stage 'cli'
    Press 'Back'
    $list = Wait-List $labels.start
    Assert-Option $labels.icon 1
    Press 'Back'
    $list = Wait-List $labels.desktop
    Assert-Option $labels.desktop 1 -toggle
    Assert-Option $labels.tray 1 -toggle
    Press 'Next'
    $list = Wait-List $labels.path
    Assert-Option $labels.path 0
    foreach ($caption in $labels.start, $labels.icon, $labels.login, $labels.runtime) {
        Assert-Option $caption -1
    }
    Press 'Next'
    $report.cli = Read-Summary $false
    if ($report.cli.installedMiB -eq $report.defaults.installedMiB) { throw 'Size did not change' }

    Record-Stage 'back'
    Press 'Back'
    $list = Wait-List $labels.path
    Press 'Back'
    $list = Wait-List $labels.desktop
    Assert-Option $labels.web 0
    Assert-Option $labels.desktop 0 -toggle
    Assert-Option $labels.tray 0 -toggle
    Press 'Next'
    $list = Wait-List $labels.start
    Assert-Option $labels.start 1
    if ($TestSignIn) { Assert-Option $labels.login 0 -toggle }
    if ([WizardControls]::State($list, $labels.icon, $false) -eq 0) { Assert-Option $labels.icon 0 -toggle }
    Press 'Next'
    $restored = Read-Summary $true
    if ($restored.installedMiB -ne $report.defaults.installedMiB -or
        $restored.downloadMiB -ne $report.defaults.downloadMiB) { throw 'Inconsistent sizes after going back' }
    $report.cleanBeforeInstall = $true

    Record-Stage 'install'
    Press 'Install'
    $list = Wait-List $labels.open 180
    Record-Stage 'finish'
    Assert-Option $labels.open 1 -toggle:$NoLaunch
    $record = Get-Content -LiteralPath "$install\maintenance\installation.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $reg = Get-ItemProperty -LiteralPath $registration
    if ($record.format -ne 2 -or $record.scope -ne 'user' -or
        $record.active.id -notmatch '^\d+\.\d+\.\d+-[0-9a-f]{12}$' -or
        !$record.active.entries.desktop -or !$record.active.entries.tray -or $record.active.entries.web -ne $false -or
        $reg.InstallLocation -ne $install -or $reg.InstallId -ne $record.installId -or !(Test-Path $arp)) {
        throw 'Unexpected installed entries or registration'
    }
    $report.entries = $record.active.entries
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in $menu, $shortcut) {
        if (!(Test-Path -LiteralPath $link -PathType Leaf) -or
            $shell.CreateShortcut($link).TargetPath -ne "$install\ivoraige.exe") { throw 'Wrong shortcut target' }
    }
    $report.shortcuts = $true
    if (Wait-For 2 { Get-InstalledProcesses }) { throw 'Launched before Finish' }
    $report.quietBeforeFinish = $true

    Record-Stage 'complete'
    Press 'Finish'
    if (!(Wait-For 10 {
        if ([SetupJourney]::Hidden($handle)) { return $true }
        if (Get-InstalledProcesses) { throw 'Application launched while wizard visible' }
    })) { throw 'Wizard remained visible' }
    if (!$ui.WaitForExit(15000) -or !$loader.WaitForExit(15000) -or $loader.ExitCode -ne 0) {
        throw 'Setup did not finish successfully'
    }
    $report.setupExit = $loader.ExitCode
    if ($NoLaunch) {
        Record-Stage 'no-launch'
        if (Wait-For 5 { Get-InstalledProcesses }) { throw 'Unexpected launch after clearing Open' }
        $report.quietAfterFinish = $true
        if ($TestSignIn) {
            Record-Stage 'login-link'
            $links = @(Get-ChildItem -LiteralPath ([Environment]::GetFolderPath('Startup')) -Filter 'ivoraige-*.lnk')
            if ($links.Count -ne 1) { throw 'Expected exactly one sign-in shortcut' }
            $item = $shell.CreateShortcut($links[0].FullName)
            if ($item.TargetPath -ne "$install\ivoraige.exe" -or
                $item.Arguments -ne ('--login --data-dir "' + $env:LOCALAPPDATA + '\ivoraige"')) {
                throw 'Unexpected sign-in shortcut'
            }
            Start-Process -FilePath $links[0].FullName
            $icon = Wait-For 10 {
                $tray = @(Get-InstalledProcesses | Where-Object Name -eq 'ivoraige-tray')
                if ($tray.Count -eq 1 -and [SetupJourney]::TrayOpen($tray[0].Id, $false, $false) -eq 'available') {
                    return $tray[0]
                }
            }
            if (!$icon -or (Wait-For 4 { Get-InstalledProcesses | Where-Object Name -ne 'ivoraige-tray' }) -or
                $icon.HasExited) { throw 'Expected only a registered tray after sign-in' }
            $report.signInIconOnly = $true
        }
        $report.success = $true
        Record-Stage 'done'
        return
    }
    $desktop = "$install\versions\$($record.active.id)\app\dist\native\ivoraige-desktop.exe"
    Record-Stage 'window'
    $window = Wait-For 35 { Get-DesktopWindow }
    if (!$window -or $window.StartTime -lt $ui.ExitTime) { throw 'Missing or premature desktop window' }
    $report.windowAfterExit = $true
    Record-Stage 'page'
    if (!(Test-Page $window)) { throw 'No usable paired workbench' }
    Record-Stage 'token-shell'
    $explorer = [SetupJourney]::InspectToken([SetupJourney]::ShellPid())
    $report.tokens = [ordered]@{
        shell = @{ il = $explorer.il; sameUser = $explorer.sameUser; unsplit = $explorer.unsplit }
        node = @()
    }
    if (!$explorer.sameUser) { throw 'Shell account mismatch' }
    Record-Stage 'token-desktop'
    Assert-LaunchToken 'desktop' $window
    Record-Stage 'token-node'
    $owned = @(Get-InstalledProcesses)
    $nodes = @($owned | Where-Object { $_.Name -eq 'node' })
    if (!$nodes.Count) { throw 'Missing installed Node host' }
    foreach ($node in $nodes) { Assert-LaunchToken 'node' $node }
    Record-Stage 'token-tray'
    $tray = @($owned | Where-Object { $_.Name -eq 'ivoraige-tray' })
    if ($tray.Count -ne 1) { throw 'Expected a single tray' }
    Assert-LaunchToken 'tray' $tray[0]
    Record-Stage 'tray-menu'
    $report.tray = [SetupJourney]::TrayOpen($tray[0].Id, $false, $false)
    if ($report.tray -ne 'available') { throw 'Missing tray workbench action' }
    $report.success = $true
    Record-Stage 'done'
} catch {
    $report.failedAt = $_.InvocationInfo.ScriptLineNumber
    $report.errorType = $_.Exception.GetType().Name
    if ($_.Exception.GetType().Name -eq 'RuntimeException') { $report.reason = $_.Exception.Message }
    [IO.File]::WriteAllText($output, ($report | ConvertTo-Json -Depth 4))
    exit 1
}
