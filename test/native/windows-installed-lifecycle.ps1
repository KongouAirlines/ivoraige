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
    if (!$child.WaitForExit(45000) -or $child.ExitCode -ne $expected) { throw 'Entry failed' }
    return $timer.ElapsedMilliseconds
}

function Owned-Processes($names) {
    Get-Process -Name $names -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and $_.Path.StartsWith($install + '\', [StringComparison]::OrdinalIgnoreCase)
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

    Record-Stage 'settings'
    $basicExe = Join-Path $appDir 'dist\tray\ivoraige-settings.exe'
    Rename-Item -LiteralPath $basicExe -NewName 'unavailable.exe'
    try { $null = Open-Entry '--settings' 1 }
    finally { Rename-Item -LiteralPath (Join-Path (Split-Path $basicExe) 'unavailable.exe') -NewName 'ivoraige-settings.exe' }
    $report.basicMs = Open-Entry '--settings'
    $basic = Wait-For 8 { Owned-Processes 'ivoraige-settings' | Where-Object { [SetupJourney]::Visible($_.MainWindowHandle) } }
    if (!$basic) { throw 'Settings not visible' }
    $null = Open-Entry '--settings'
    if (@(Owned-Processes 'ivoraige-settings').Count -ne 1 -or $basic.HasExited) { throw 'Settings not reused' }
    if ((Owned-Processes @('node','ivoraige-desktop')) -or (Get-Process -Name msedgewebview2 -ErrorAction SilentlyContinue)) {
        throw 'Basic settings require the installed native program only'
    }
    if (!$basic.CloseMainWindow() -or !$basic.WaitForExit(8000)) { throw 'Settings did not close' }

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
