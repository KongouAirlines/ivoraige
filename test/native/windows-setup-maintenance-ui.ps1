# SPDX-License-Identifier: MIT
# Fresh, offline 64-bit Windows Sandbox only. Never accept runtime terms.
using namespace System.Windows.Automation
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Results)

$ErrorActionPreference = 'Stop'
$Language = 'en'
. (Join-Path $PSScriptRoot 'windows-setup-ui.ps1')
if (![Environment]::Is64BitProcess) { throw 'Use a 64-bit guest shell' }
$output = Join-Path $Results 'maintenance-ui.json'
if (Test-Path -LiteralPath $output) { throw 'Use a fresh results folder' }
$null = [IO.Directory]::CreateDirectory($Results)
$report = [ordered]@{ stage = 'start'; success = $false; stages = [ordered]@{} }
$timer = [Diagnostics.Stopwatch]::StartNew()
$labels.modify = 'Change components, shortcuts or startup options'
$labels.repair = 'Repair program files and keep current options'
$labels.remove = 'Uninstall ivoraige'
$quiet = '/CURRENTUSER /LANG=en /VERYSILENT /SUPPRESSMSGBOXES /NORESTART'
$receipt = Join-Path $install 'maintenance\installation.json'

function Read-Installation([bool]$withTray) {
    $state = Get-Content -LiteralPath $receipt -Raw -Encoding UTF8 | ConvertFrom-Json
    $reg = Get-ItemProperty -LiteralPath $registration
    if ($state.format -ne 2 -or $state.scope -ne 'user' -or !$state.installId -or !$state.revision -or
        $reg.InstallLocation -ne $install -or $reg.InstallId -ne $state.installId -or
        $reg.Revision -ne $state.revision -or !(Test-Path -LiteralPath $arp) -or
        $state.active.id -notmatch '^\d+\.\d+\.\d+-[0-9a-f]{12}$' -or
        !$state.active.entries.desktop -or $state.active.entries.tray -ne $withTray -or
        $state.active.entries.web -ne $false) { throw 'Wrong installed components or registration' }
    if (!(Test-Path -LiteralPath $menu -PathType Leaf) -or (Test-Path -LiteralPath $shortcut) -or
        $shell.CreateShortcut($menu).TargetPath -ne "$install\ivoraige.exe") { throw 'Wrong shortcuts' }
    return $state
}

function Confirm-Workbench($state) {
    $desktop = "$install\versions\$($state.active.id)\app\dist\native\ivoraige-desktop.exe"
    $view = Wait-For 35 { Get-DesktopWindow }
    if (!$view -or !(Test-Page $view)) { throw 'No paired desktop' }
    $owned = @(Get-InstalledProcesses)
    $trays = @($owned | Where-Object Name -eq 'ivoraige-tray')
    if ($state.active.entries.tray) {
        if ($trays.Count -ne 1 -or $trays[0].Path -ne "$install\versions\$($state.active.id)\app\dist\tray\ivoraige-tray.exe") {
            throw 'Wrong tray process'
        }
        if (!(Wait-For 8 { [SetupJourney]::TrayOpen($trays[0].Id, $false, $false) -eq 'available' })) {
            throw 'Missing tray icon or workbench action'
        }
        $report.trayReady = $true
    } elseif ($trays.Count) { throw 'Removed tray started' }
    if (!($owned | Where-Object Name -eq 'node')) { throw 'Missing installed host' }
    return $view
}

function Test-TrayMaintenance($before) {
    Record-Stage 'tray-management'
    Set-ItemProperty -LiteralPath $arp -Name DisplayVersion -Value '0.1.1'
    $tray = Get-Process -Name ivoraige-tray
    $started = Get-Date
    if ([SetupJourney]::TrayManage($tray.Id) -ne 'available') { throw 'Missing tray maintenance action' }
    $loader = Wait-For 15 {
        Get-Process -Name ivoraige-setup -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq "$install\maintenance\ivoraige-setup.exe" }
    }
    if (!$loader) { throw 'Wrong management program' }
    $wizard = Wait-For 25 { Get-SetupWindow 'TWizardForm' }
    if (!$wizard) { throw 'Tray did not open maintenance' }
    $handle = [IntPtr]$wizard.Current.NativeWindowHandle
    $list = Wait-List $labels.modify
    Assert-Option $labels.modify 1
    Assert-Option $labels.repair 0
    $ui = Get-Process -Id $wizard.Current.ProcessId
    if (!$ui.CloseMainWindow()) { throw 'Cannot cancel maintenance' }
    if (!$loader.WaitForExit(12000) -or $tray.HasExited -or (Read-Installation $true).revision -ne $before.revision) {
        throw 'Cancelling changed the installed copy or failed to close the wizard'
    }
    if ((Get-ItemProperty -LiteralPath $arp).DisplayVersion -ne $before.active.version) {
        throw 'Cancelled maintenance left a stale Windows version'
    }
    $report.trayManagement = $true
}

function Run-Maintenance($action, $before) {
    Record-Stage "$action-open"
    $started = Get-Date
    $loader = Start-Process -FilePath $Setup -ArgumentList '/CURRENTUSER /LANG=en' -PassThru
    $wizard = Wait-For 45 { Get-SetupWindow 'TWizardForm' }
    if (!$wizard) { throw 'Missing maintenance wizard' }
    $handle = [IntPtr]$wizard.Current.NativeWindowHandle
    $ui = Get-Process -Id $wizard.Current.ProcessId
    $null = $ui.Handle
    $list = Wait-List $labels.modify
    Assert-Option $labels.modify 1
    Assert-Option $labels.remove 0
    Assert-Option $labels.repair 0 -toggle:($action -eq 'repair')
    $report.actions = $true
    Press 'Next'
    if ($action -eq 'modify') {
        Record-Stage 'modify-previous'
        $list = Wait-List $labels.desktop
        Assert-Option $labels.desktop 1
        Assert-Option $labels.web 0
        Assert-Option $labels.tray 1
        Press 'Next'
        $list = Wait-List $labels.start
        Assert-Option $labels.start 1
        foreach ($caption in $labels.login, $labels.icon, $labels.path) { Assert-Option $caption 0 }
        $report.previousOptions = $true
        Press 'Back'
        $list = Wait-List $labels.desktop
        Assert-Option $labels.tray 1 -toggle
        Press 'Next'
        $list = Wait-List $labels.start
        Assert-Option $labels.start 1
        Assert-Option $labels.login -1
        Press 'Next'
    }
    # Neither flow may stop on a location page. Repair goes straight to review.
    Record-Stage "$action-review"
    $memo = Wait-For 10 { Read-Visible 'TNewMemo' }
    if (!$memo -or !$memo.Contains($labels.scope) -or $memo.Contains($labels.tray) -or
        !$memo.Contains('Setup will close idle ivoraige windows') -or
        ($action -eq 'modify' -and (!$memo.Contains($labels.desktop) -or !$memo.Contains($labels.start)))) {
        throw 'Missing or unexpected maintenance summary'
    }
    $owned = @(Get-InstalledProcesses | Where-Object Name -in 'ivoraige-desktop','ivoraige-tray','node')
    foreach ($process in $owned) { $null = $process.Handle }
    if (!($owned | Where-Object Name -eq 'ivoraige-desktop') -or !($owned | Where-Object Name -eq 'node') -or
        [bool]($owned | Where-Object Name -eq 'ivoraige-tray') -ne $before.active.entries.tray -or
        (Read-Installation $before.active.entries.tray).revision -ne $before.revision) {
        throw 'Review closed or changed the active installation'
    }
    Record-Stage "$action-apply"
    Press 'Install'
    $list = Wait-List $labels.open 180
    Record-Stage "$action-finish"
    Assert-Option $labels.open 1
    $after = Read-Installation $false
    if ($before.installId -ne $after.installId -or $before.revision -eq $after.revision -or
        $before.active.id -eq $after.active.id) { throw 'Maintenance did not replace the original installation in place' }
    if (($owned | Where-Object { !$_.HasExited }) -or (Get-InstalledProcesses)) {
        throw 'Old client survived or replacement opened before Finish'
    }
    $report[$action] = [ordered]@{ previousExited = $true; replaced = $true; entries = $after.active.entries }
    Press 'Finish'
    if (!$ui.WaitForExit(15000) -or !$loader.WaitForExit(15000) -or $loader.ExitCode -ne 0) {
        throw 'Maintenance wizard did not finish successfully'
    }
    Record-Stage "$action-reopen"
    $view = Confirm-Workbench $after
    if ($view.StartTime -lt $ui.ExitTime) { throw 'Workbench opened before the wizard exited' }
    $report[$action].reopened = $true
    return $after
}

function Test-Draft($state) {
    Record-Stage 'draft-edit'
    $desktop = "$install\versions\$($state.active.id)\app\dist\native\ivoraige-desktop.exe"
    $view = Get-DesktopWindow
    if (!$view -or !$view.CloseMainWindow() -or !$view.WaitForExit(10000)) { throw 'Clean desktop did not close' }
    Start-Process -FilePath "$install\ivoraige.exe" -ArgumentList '--settings'
    $view = Wait-For 35 { Get-DesktopWindow }
    $runtime = Wait-For 25 { Find-Control $view ([ControlType]::Button) '^(连接与运行|Connection and runtime)$' }
    if (!$runtime) { throw 'Missing settings' }
    Invoke-Control $runtime
    $draftField = { Find-Control $view ([ControlType]::Spinner) '^(默认翻译超时|Default translation timeout)' }
    $field = Wait-For 8 $draftField
    $field.GetCurrentPattern([ValuePattern]::Pattern).SetValue('12345')
    if (!(Wait-For 5 { (& $draftField).GetCurrentPropertyValue([ValuePattern]::ValueProperty) -eq '12345' })) {
        throw 'Could not create a draft'
    }

    Record-Stage 'draft-repair'
    # Keep the full Inno log inside the disposable guest. Export no user paths.
    $log = Join-Path $env:TEMP ("maintenance-" + [guid]::NewGuid().ToString('N') + '.log')
    $retry = Start-Process -FilePath $Setup -ArgumentList ($quiet + ' /ACTION=repair /LOG="' + $log + '"') -PassThru
    if (!$retry.WaitForExit(180000)) { throw 'Repair with a draft timed out' }
    $report.draftExit = $retry.ExitCode
    $report.busyMessage = [IO.File]::ReadAllText($log).Contains('ivoraige is still in use')
    if ($retry.ExitCode -ne 7 -or !$report.busyMessage -or $view.HasExited -or
        (Read-Installation $false).revision -ne $state.revision -or
        !(Wait-For 8 { (& $draftField).GetCurrentPropertyValue([ValuePattern]::ValueProperty) -eq '12345' })) {
        throw 'Missing busy refusal or lost draft'
    }
    $report.draftRetained = $true
    Record-Stage 'draft-remove'
    $uninstaller = (Get-ItemProperty -LiteralPath $arp).UninstallString.Trim('"')
    if ($uninstaller -ne "$install\maintenance\unins000.exe") { throw 'Unexpected uninstall command' }
    $remove = Start-Process -FilePath $uninstaller -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -PassThru
    if (!$remove.WaitForExit(45000) -or !$remove.ExitCode -or $view.HasExited -or
        !(Test-Path -LiteralPath "$install\maintenance\ivoraige-maintenance.exe") -or
        (Read-Installation $false).revision -ne $state.revision -or
        !(Wait-For 8 { (& $draftField).GetCurrentPropertyValue([ValuePattern]::ValueProperty) -eq '12345' })) {
        throw 'Uninstall did not preserve an active edit'
    }
    $report.uninstallBlocked = $true
}

try {
    Record-Stage 'clean'
    Assert-Clean
    if ((Test-Path 'HKLM:\Software\ivoraige\Install') -or (Test-Path "$env:LOCALAPPDATA\ivoraige") -or
        $env:IVORAIGE_DATA_DIR) { throw 'Use a clean guest' }
    Initialize-WizardControls
    $shell = New-Object -ComObject WScript.Shell
    Record-Stage 'install'
    $first = Start-Process -FilePath $Setup -ArgumentList $quiet -PassThru
    if (!$first.WaitForExit(180000) -or $first.ExitCode -ne 0) { throw 'Silent user setup failed' }
    $original = Read-Installation $true
    if (Get-InstalledProcesses) { throw 'Silent setup started the application' }
    Record-Stage 'start-menu'
    Start-Process -FilePath $menu
    $null = Confirm-Workbench $original
    Test-TrayMaintenance $original
    $changed = Run-Maintenance 'modify' $original
    $repaired = Run-Maintenance 'repair' $changed
    Test-Draft $repaired
    $report.success = $true
    Record-Stage 'done'
} catch {
    $report.failedAt = $_.InvocationInfo.ScriptLineNumber
    $report.errorType = $_.Exception.GetType().Name
    if ($report.errorType -eq 'RuntimeException') { $report.reason = $_.Exception.Message }
    [IO.File]::WriteAllText($output, ($report | ConvertTo-Json -Depth 4))
    exit 1
}
