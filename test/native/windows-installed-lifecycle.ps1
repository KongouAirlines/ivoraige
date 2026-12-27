# SPDX-License-Identifier: MIT
# Exercise an all-entries staging tree in a disposable user profile. Never
# modify an existing installation or use this test on the Windows host.
param([Parameter(Mandatory)][string]$Fixture, [Parameter(Mandatory)][string]$Results)

$ErrorActionPreference = 'Stop'
if ([Environment]::UserName -ne 'WDAGUtilityAccount') { throw 'Windows Sandbox guest required' }
. (Join-Path $PSScriptRoot 'windows-workbench.ps1')
$install = Join-Path $env:LOCALAPPDATA 'Programs\ivoraige entry probe'
$env:IVORAIGE_DATA_DIR = Join-Path $env:LOCALAPPDATA 'ivoraige probe data'
$output = Join-Path $Results 'entry.json'
if ((Test-Path $install) -or (Test-Path $env:IVORAIGE_DATA_DIR) -or (Test-Path $output)) { throw 'Clean guest required' }
$report = [ordered]@{ stage = 'copy'; success = $false }

function Record-Stage($stage) {
    $report.stage = $stage
    [IO.File]::WriteAllText($output, ($report | ConvertTo-Json))
}

function Commit-Entries([bool]$includeDesktop, [bool]$includeTray) {
    # Simulate the one atomic maintenance commit. Leave the files in place
    # so probing the filesystem instead of the receipt fails the test.
    $state.active.entries.desktop = $includeDesktop
    $state.active.entries.tray = $includeTray
    $state.active.entries.web = $false
    $state.revision = [Guid]::NewGuid().ToString()
    [IO.File]::WriteAllText("$record.new", ($state | ConvertTo-Json -Depth 6 -Compress))
    [IO.File]::Replace("$record.new", $record, "$record.old", $true)
}

function Open-Entry([string]$options, [int]$expected = 0) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = Join-Path $install 'ivoraige.exe'
    $start.WorkingDirectory = $env:TEMP
    $start.Arguments = $options
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $child = [Diagnostics.Process]::Start($start)
    $streams = [Threading.Tasks.Task[]]@($child.StandardOutput.ReadToEndAsync(), $child.StandardError.ReadToEndAsync())
    if (!$child.WaitForExit(45000) -or $child.ExitCode -ne $expected) { throw 'Entry failed' }
    if (![Threading.Tasks.Task]::WaitAll($streams, 3000)) { throw 'Background process inherited launcher output' }
    return $timer.ElapsedMilliseconds
}

function Owned-Processes($names) {
    Get-Process -Name $names -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and $_.Path.StartsWith($install + '\', [StringComparison]::OrdinalIgnoreCase)
    }
}

function Get-BasicWindow([int]$except = 0) {
    Wait-For 8 {
        Owned-Processes 'ivoraige-settings' | Where-Object {
            $_.Path -eq $basicExe -and $_.Id -ne $except -and [SetupJourney]::BasicWindow($_.Id, $false)
        }
    }
}

function Close-BasicWindow($process) {
    !$process.HasExited -and [SetupJourney]::BasicWindow($process.Id, $true) -and $process.WaitForExit(8000)
}

function Get-HostOption($view) {
    $item = Find-Control $view ([System.Windows.Automation.ControlType]::CheckBox) '^(启动托盘时同时启动后台|Start the host with the tray)$'
    if ($item) { $item.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern) }
}

function Test-SettingsFailures {
    # A real x64 process that never presents a settings window. Verify the launcher
    # ran it with the public settings request before trusting either failure.
    $folder = Split-Path $basicExe
    $started = Join-Path $folder 'probe.started'
    $stall = Join-Path $folder 'probe.wait'
    $backup = Join-Path $folder 'unavailable.exe'
    Rename-Item -LiteralPath $basicExe -NewName 'unavailable.exe'
    try {
        Record-Stage 'settings-missing'
        $null = Open-Entry '--settings' 1
        Record-Stage 'settings-early-exit'
        $compiler = [Microsoft.CSharp.CSharpCodeProvider]::new()
        $options = [System.CodeDom.Compiler.CompilerParameters]::new()
        $options.GenerateExecutable = $true
        $options.CompilerOptions = '/platform:x64'
        $options.OutputAssembly = $basicExe
        $null = $options.ReferencedAssemblies.Add('System.dll')
        $null = $options.ReferencedAssemblies.Add('System.Windows.Forms.dll')
        $source = @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
class InvisibleSettings {
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
    static int Main(string[] args) {
        if (!Environment.Is64BitProcess || args.Length != 1 || args[0] != "--basic-settings") return 2;
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        bool wait = File.Exists(Path.Combine(dir, "probe.wait"));
        var tool = new NativeWindow();
        if (wait) {
            // Match Winit's ownerless WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE event target.
            // WS_VISIBLE | WS_POPUP makes it enumerable, but entirely off screen.
            tool.CreateHandle(new CreateParams { Caption = "", X = -32000, Y = -32000,
                Width = 22, Height = 22, Style = unchecked((int)0x90000000), ExStyle = 0x08000080 });
            if (!IsWindowVisible(tool.Handle)) return 3;
        }
        File.WriteAllText(Path.Combine(dir, "probe.started"), System.Diagnostics.Process.GetCurrentProcess().Id.ToString());
        if (wait) {
            using (var timer = new Timer { Interval = 13000 }) {
                timer.Tick += delegate { Application.ExitThread(); };
                timer.Start();
                Application.Run();
            }
            tool.DestroyHandle();
        }
        return 0;
    }
}
"@
        try { $build = $compiler.CompileAssemblyFromSource($options, [string[]]@($source)) }
        finally { $compiler.Dispose() }
        if ($build.Errors.HasErrors) { throw 'Cannot create the headless settings fixture' }
        $report.earlyExitMs = Open-Entry '--settings' 1
        if (!(Test-Path -LiteralPath $started) -or (Owned-Processes 'ivoraige-settings')) {
            throw 'Settings did not run and exit'
        }
        Remove-Item -LiteralPath $started
        Record-Stage 'settings-no-window'
        [IO.File]::WriteAllText($stall, 'wait')
        $report.noWindowMs = Open-Entry '--settings' 1
        if (!(Test-Path -LiteralPath $started) -or $report.noWindowMs -lt 5000 -or $report.noWindowMs -ge 10000) {
            throw 'Expected the tray window timeout before the launcher timeout'
        }
    } finally {
        try {
            if (Test-Path -LiteralPath $started) {
                $fixtureId = [int][IO.File]::ReadAllText($started)
                foreach ($child in (Owned-Processes 'ivoraige-settings')) {
                    if ($child.Id -eq $fixtureId -and $child.Path -eq $basicExe -and !$child.WaitForExit(100)) {
                        $child.Kill()
                        if (!$child.WaitForExit(3000)) { throw 'Headless fixture remained' }
                    }
                }
            }
        } finally {
            Remove-Item -LiteralPath $started, $stall, $basicExe -ErrorAction SilentlyContinue
            Rename-Item -LiteralPath $backup -NewName 'ivoraige-settings.exe'
        }
    }
}

try {
    Record-Stage 'copy'
    robocopy.exe $Fixture $install /E /R:1 /W:1 /NFL /NP /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Fixture copy failed' }
    $record = Join-Path $install 'maintenance\installation.json'
    $state = Get-Content -LiteralPath $record -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($state.format -ne 2 -or $state.active.id -notmatch '^\d+\.\d+\.\d+-[0-9a-f]{12}$') { throw 'Unexpected version' }
    $appDir = Join-Path $install ('versions\' + $state.active.id + '\app')
    $desktop = Join-Path $appDir 'dist\native\ivoraige-desktop.exe'
    Record-Stage 'icon'
    Commit-Entries $false $true
    $report.iconMs = Open-Entry '--tray-only'
    $tray = Owned-Processes 'ivoraige-tray'
    if (@($tray).Count -ne 1) { throw 'Wrong tray count' }
    $report.iconMenu = [SetupJourney]::TrayOpen($tray.Id, $false, $false)
    if ($report.iconMenu -ne 'basic') { throw 'Missing basic settings' }
    Start-Sleep -Milliseconds 1500
    if (Owned-Processes @('node','ivoraige-desktop','ivoraige-settings')) { throw 'Unexpected business process' }
    if (Get-Process -Name msedgewebview2 -ErrorAction SilentlyContinue) { throw 'WebView not expected' }
    $tray.Refresh()
    $report.iconPrivateBytes = $tray.PrivateMemorySize64

    Record-Stage 'first-settings'
    $basicExe = Join-Path $appDir 'dist\tray\ivoraige-settings.exe'
    $text = [System.Windows.Automation.ControlType]::Text
    $report.firstBasicMs = Open-Entry ''
    $first = Get-BasicWindow
    if (!$first -or $tray.HasExited -or @(Owned-Processes 'ivoraige-settings').Count -ne 1 -or
        !(Wait-For 6 { Find-Control $first $text '^(你好。欢迎使用 ivoraige|Hello\. Welcome to ivoraige\.)$' })) {
        throw 'First manual open did not show the introduction on the existing tray'
    }
    if (!(Close-BasicWindow $first)) { throw 'Introduction did not close' }
    $null = Open-Entry ''
    if ((Wait-For 2 { Owned-Processes 'ivoraige-settings' }) -or $tray.HasExited) { throw 'Introduction repeated' }
    $report.firstBasicOnce = $true

    Test-SettingsFailures
    Record-Stage 'settings'
    $report.basicMs = Open-Entry '--settings'
    $basic = Get-BasicWindow
    if (!$basic) { throw 'Settings not visible' }
    $null = Open-Entry '--settings'
    if (@(Owned-Processes 'ivoraige-settings').Count -ne 1 -or $basic.HasExited) { throw 'Settings not reused' }
    if ((Owned-Processes @('node','ivoraige-desktop')) -or (Get-Process -Name msedgewebview2 -ErrorAction SilentlyContinue)) {
        throw 'Basic settings require the installed native program only'
    }

    Record-Stage 'settings-revision'
    $option = Wait-For 6 { Get-HostOption $basic }
    if (!$option -or $option.Current.ToggleState -ne 'Off') { throw 'Unexpected host startup preference' }
    $option.Toggle()
    if (!(Wait-For 6 { (Get-HostOption $basic).Current.ToggleState -eq 'On' })) { throw 'Cannot edit startup option' }
    # The same executable and data directory now have a new revision.
    Commit-Entries $false $true
    $save = Wait-For 6 { Find-Control $basic ([System.Windows.Automation.ControlType]::Button) '^(保存启动选项|Save startup options)$' }
    if (!$save) { throw 'Missing startup options action' }
    Invoke-Control $save
    if (!(Wait-For 8 { Find-Control $basic $text '^(安装已变更或暂不可用|Installation changed or unavailable)' })) {
        throw 'Old settings did not reject the stale save'
    }
    $null = Open-Entry '--settings'
    $fresh = Get-BasicWindow $basic.Id
    if (!$fresh -or $tray.HasExited -or @(Owned-Processes 'ivoraige-settings').Count -ne 2 -or
        !(Wait-For 6 { (Get-HostOption $fresh).Current.ToggleState -eq 'Off' }) -or
        (Get-HostOption $basic).Current.ToggleState -ne 'On') {
        throw 'Revision switch reused old settings, applied stale options or lost the draft'
    }
    $report.basicDraftRetained = $true
    if (!(Close-BasicWindow $basic)) { throw 'Old settings did not close' }
    if (!(Close-BasicWindow $fresh)) { throw 'New settings did not close' }

    Record-Stage 'damaged'
    Rename-Item -LiteralPath $desktop -NewName 'held.exe'
    try {
        Commit-Entries $true $true
        $null = Open-Entry '--tray-only'
        $report.damagedMenu = [SetupJourney]::TrayOpen($tray.Id, $false, $false)
        if ($report.damagedMenu -ne 'repair') { throw 'Installed but damaged should offer repair' }
    } finally {
        Rename-Item -LiteralPath (Join-Path (Split-Path $desktop) 'held.exe') -NewName 'ivoraige-desktop.exe'
    }

    Record-Stage 'open'
    Commit-Entries $true $true
    $report.menu = [SetupJourney]::TrayOpen($tray.Id, $false, $true)
    if ($report.menu -ne 'available' -or $tray.HasExited) { throw 'Existing tray did not refresh' }
    $app = Wait-For 30 { Get-DesktopWindow }
    if (!$app -or !(Test-Page $app)) { throw 'No paired workbench' }
    $report.reopenMs = Open-Entry ''
    if ((Get-DesktopWindow).Id -ne $app.Id -or @(Owned-Processes 'ivoraige-desktop').Count -ne 1) { throw 'Window not reused' }

    Record-Stage 'tray-loss'
    $window = $app.MainWindowHandle
    if (![SetupJourney]::CloseToTray($tray.Id) -or !$app.CloseMainWindow()) { throw 'Unable to request hide' }
    if (!(Wait-For 6 { [SetupJourney]::Hidden($window) }) -or $app.HasExited) { throw 'Not hidden' }
    # Only the tray process from this isolated fixture, never another user's session.
    if ($tray.Path -ne (Join-Path $appDir 'dist\tray\ivoraige-tray.exe')) { throw 'Wrong tray' }
    $tray.Kill()
    if (!(Wait-For 8 { [SetupJourney]::OnTaskbar($window) })) { throw 'Hidden window stranded' }

    Record-Stage 'without-tray'
    Commit-Entries $true $false
    $null = Open-Entry '--login'
    $null = Open-Entry '--tray-only' 1
    if (![SetupJourney]::OnTaskbar($window)) { throw 'Stale sign-in restored the desktop' }
    $report.restoreMs = Open-Entry ''
    if ((Get-DesktopWindow).Id -ne $app.Id -or !(Test-Page $app)) { throw 'Window not restored' }
    if (Owned-Processes 'ivoraige-tray') { throw 'Removed tray started' }
    if (!$app.CloseMainWindow() -or !$app.WaitForExit(8000)) { throw 'Cannot exit without tray' }
    $report.noTrayMs = Open-Entry ''
    $app = Get-DesktopWindow
    if (!$app -or !(Test-Page $app) -or (Owned-Processes 'ivoraige-tray')) { throw 'Desktop needs a tray' }
    if (!$app.CloseMainWindow() -or !$app.WaitForExit(8000)) { throw 'Final window remained' }
    Record-Stage 'unsaved'
    $null = Open-Entry '--settings'
    $app = Get-DesktopWindow
    $button = [System.Windows.Automation.ControlType]::Button
    $runtime = Wait-For 8 { Find-Control $app $button '^(连接与运行|Connection and runtime)$' }
    if (!$runtime) { throw 'Settings not available' }
    Invoke-Control $runtime
    $spinner = [System.Windows.Automation.ControlType]::Spinner
    $read = { Find-Control $app $spinner '^(默认翻译超时|Default translation timeout)' }
    $field = Wait-For 6 $read
    $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('12345')
    $value = [System.Windows.Automation.ValuePattern]::ValueProperty
    $null = Open-Entry '--settings'
    if ((Get-DesktopWindow).Id -ne $app.Id -or (& $read).GetCurrentPropertyValue($value) -ne '12345') {
        throw 'A second settings request lost the draft'
    }
    if (!$app.CloseMainWindow()) { throw 'Settings close failed' }
    $cancel = Wait-For 8 { Find-Control $app $button '^(取消|Cancel)$' }
    if (!$cancel) { throw 'Missing discard prompt' }
    Invoke-Control $cancel
    $report.draftRetained = (Wait-For 6 $read).GetCurrentPropertyValue($value) -eq '12345'
    if (!$report.draftRetained -or !$app.CloseMainWindow()) { throw 'Cancellation lost the draft' }
    $discard = Wait-For 8 { Find-Control $app $button '^(确定|OK)$' }
    if (!$discard) { throw 'No explicit discard' }
    Invoke-Control $discard
    if (!$app.WaitForExit(8000)) { throw 'Settings still running after discard' }

    $report.success = $true
    Record-Stage 'done'
} catch {
    $report.line = $_.InvocationInfo.ScriptLineNumber
    Record-Stage $report.stage
    exit 1
}
