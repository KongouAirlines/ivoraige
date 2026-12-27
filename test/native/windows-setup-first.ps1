# SPDX-License-Identifier: MIT
# Actual public EXE, visible wizard and installed workbench. Run only in a
# clean Windows Sandbox with networking disabled. Never accept runtime terms.
using namespace System.Windows.Automation
param(
    [Parameter(Mandatory)][string]$Setup,
    [Parameter(Mandatory)][string]$Results,
    [ValidateSet('en', 'zh')][string]$Language = 'en',
    [switch]$NoLaunch,
    [switch]$Explorer,
    [switch]$Screenshots,
    [switch]$TestSignIn
)

$ErrorActionPreference = 'Stop'
if ($Explorer -and $TestSignIn) { throw 'Explorer uses the default task selection' }
if ($TestSignIn -and !$NoLaunch) { throw 'Test sign-in separately after clearing Open' }
. (Join-Path $PSScriptRoot 'windows-setup-ui.ps1')
$output = Join-Path $Results 'first.json'
if (Test-Path -LiteralPath $output) { throw 'Use a fresh results folder' }
$null = [IO.Directory]::CreateDirectory($Results)
$report = [ordered]@{ stage = 'start'; success = $false; language = $Language; launch = !$NoLaunch; explorer = [bool]$Explorer; stages = [ordered]@{} }
$timer = [Diagnostics.Stopwatch]::StartNew()

function Start-ExplorerSetup {
    # A dedicated guest folder disambiguates matching names in other Explorer windows.
    $directory = Join-Path $env:TEMP ('ivoraige-download-' + [Guid]::NewGuid())
    $null = New-Item -ItemType Directory -Path $directory
    $name = [IO.Path]::GetFileName($Setup)
    $file = Join-Path $directory $name
    Copy-Item -LiteralPath $Setup -Destination $file
    if (!$report.sha256) { $report.sha256 = (Get-FileHash -LiteralPath $Setup).Hash }
    if ($report.sha256 -ne (Get-FileHash -LiteralPath $file).Hash) { throw 'Installer copy differs' }
    $context = [WizardControls]::SetThreadDpiAwarenessContext([IntPtr](-4))
    if (!$context.ToInt64()) { throw 'Physical Explorer coordinates unavailable' }
    try {
        $shell = New-Object -ComObject Shell.Application
        if ($report.pairedAgain) {
            # Explorer can open behind the running workbench in the sandbox.
            $shell.MinimizeAll()
            Start-Sleep -Milliseconds 800
        }
        Start-Process -FilePath "$env:WINDIR\explorer.exe" -ArgumentList ('/select,"' + $file + '"')
        $point = Wait-For 20 {
            foreach ($folder in $shell.Windows()) {
                if ($folder.Document.Folder.Self.Path -ne $directory) { continue }
                $owner = [AutomationElement]::FromHandle([IntPtr]$folder.HWND)
                if ($owner.Current.ClassName -ne 'CabinetWClass' -or
                    (Get-Process -Id $owner.Current.ProcessId).Name -ne 'explorer') { continue }
                foreach ($caption in $name, [IO.Path]::GetFileNameWithoutExtension($name)) {
                    $item = $owner.FindFirst([TreeScope]::Descendants, [PropertyCondition]::new(
                        [AutomationElement]::NameProperty, $caption))
                    if (!$item -or $item.Current.IsOffscreen) { continue }
                    # Wait until Explorer has finished positioning its list. A child may have PID 0.
                    $candidate = [Windows.Point]::new(0, 0)
                    if (!$item.TryGetClickablePoint([ref]$candidate)) { continue }
                    $element = [AutomationElement]::FromPoint($candidate)
                    while ($element -and $element.Current.ClassName -ne 'CabinetWClass') {
                        if ([Automation]::Compare($item, $element)) { return $candidate }
                        $element = [TreeWalker]::RawViewWalker.GetParent($element)
                    }
                }
            }
        }
        if (!$point) { throw 'Installer not clickable in Explorer' }
        [WizardControls]::DoubleClick([int]$point.X, [int]$point.Y)
    } finally {
        $null = [WizardControls]::SetThreadDpiAwarenessContext($context)
    }
    $process = Wait-For 30 {
        Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($name)) -ErrorAction SilentlyContinue |
            Where-Object Path -eq $file | Select-Object -First 1
    }
    if (!$process) { throw 'Explorer did not launch this installer' }
    $null = $process.Handle
    return $process
}

function Save-WizardPage($page) {
    $inspect = $page -eq 'choices' -and $Language -eq 'zh'
    if (!$Screenshots -and !$inspect) { return }
    $file = if ($Screenshots) { Join-Path $Results "$page-$Language.png" }
    $region = [IntPtr]::Zero
    if ($inspect) {
        Record-Stage 'glyphs'
        $region = $list
    }
    Start-Sleep -Milliseconds 350
    $boxes = [WizardControls]::Capture($handle, $file, $region)
    if ($inspect) {
        $report.repeatedBoxes = $boxes
        if ($boxes) { throw 'Repeating missing-glyph boxes in component list' }
    }
}

function Read-Summary([bool]$gui) {
    $memo = Wait-For 10 { Read-Visible 'TNewMemo' }
    if (!$memo -or !$memo.Contains($install) -or !$memo.Contains($labels.scope) -or
        !$memo.Contains($labels.base) -or $memo.Contains($labels.web) -or
        $memo.Contains($labels.desktop) -ne $gui -or $memo.Contains($labels.tray) -ne $gui -or
        $memo.Contains($labels.start) -ne $gui -or $memo.Contains($labels.icon) -ne ($gui -and !$Explorer) -or
        $memo -notmatch $labels.sizes) { throw 'Wrong confirmation details' }
    $sizes = @{ downloadMiB = $Matches[1]; installedMiB = $Matches[2] }
    Assert-Clean
    return $sizes
}

function Open-Wizard($step) {
    $started = Get-Date
    if ($Explorer) {
        Record-Stage "$step-double-click"
        $loader = Start-ExplorerSetup
    } else {
        $loader = Start-Process -FilePath $Setup -ArgumentList "/LANG=$Language" -PassThru
    }
    Record-Stage "$step-scope"
    $scope = Wait-For 45 {
        $dialog = Get-SetupWindow '#32770'
        if (!$dialog) { $dialog = Get-SetupWindow 'TTaskDialogForm' }
        if (Get-Button $dialog $labels.machine) { Get-Button $dialog $labels.user }
    }
    if (!$scope) { throw 'Current user was not recommended' }
    Press-Button $scope
    Record-Stage "$step-wizard"
    $wizard = Wait-For 15 { Get-SetupWindow 'TWizardForm' }
    if (!$wizard) { throw 'Missing wizard' }
    $handle = [IntPtr]$wizard.Current.NativeWindowHandle
    $report.dpi = [WizardControls]::GetDpiForWindow($handle)
    $ui = Get-Process -Id $wizard.Current.ProcessId
    $null = $ui.Handle # Keep the exit timestamp available after a fast Finish.
}

function Change-Desktop([int]$current) {
    $step = if ($current) { 'remove-desktop' } else { 'restore-desktop' }
    $previous = Get-ItemProperty -LiteralPath $registration
    # Reopen a fresh copy while the previously selected application is running.
    . Open-Wizard $step
    Record-Stage "$step-maintenance"
    $modify = if ($Language -eq 'zh') { '修改组件、快捷方式和启动选项' } else { 'Change components, shortcuts or startup options' }
    $list = Wait-List $modify
    Assert-Option $modify 1
    Save-WizardPage $step
    Press 'Next'
    $list = Wait-List $labels.desktop
    Assert-Option $labels.desktop $current -toggle
    Assert-Option $labels.tray 1
    Assert-Option $labels.web 0
    Press 'Next'
    $list = Wait-List $labels.start
    Assert-Option $labels.start 1
    Press 'Next'
    if (!(Get-InstalledProcesses)) { throw 'Application stopped before confirmation' }
    Record-Stage "$step-install"
    Press 'Install'
    $list = Wait-List $labels.open 120
    Assert-Option $labels.open 1
    $record = Get-Content -LiteralPath "$install\maintenance\installation.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $reg = Get-ItemProperty -LiteralPath $registration
    if ($record.installId -ne $previous.InstallId -or $record.revision -eq $previous.Revision -or
        $record.revision -ne $reg.Revision -or $record.active.entries.desktop -eq [bool]$current -or
        !$record.active.entries.tray -or $record.active.entries.web -or (Get-InstalledProcesses)) {
        throw 'Maintenance left an inconsistent installation'
    }
    Press 'Finish'
    if (!$loader.WaitForExit(18000) -or $loader.ExitCode -ne 0) { throw 'Maintenance failed' }
    Record-Stage "$step-launch"
    $tray = Wait-For 25 { Get-InstalledProcesses | Where-Object Name -eq 'ivoraige-tray' }
    if (!$tray) { throw 'No tray after changing desktop' }
    if ($current) {
        if (Wait-For 3 { Get-InstalledProcesses | Where-Object Name -in 'ivoraige-settings','ivoraige-desktop','node' }) {
            throw 'Maintenance opened a window or host instead of just the icon'
        }
        $report.iconOnly = $true
    } else {
        $desktop = "$install\versions\$($record.active.id)\app\dist\native\ivoraige-desktop.exe"
        $view = Wait-For 35 { Get-DesktopWindow }
        if (!$view -or !(Test-Page $view)) { throw 'No paired workbench after adding desktop' }
        $report.desktopRestored = $true
    }
}

function Assert-LaunchToken($role, $process) {
    $facts = [SetupJourney]::InspectToken($process.Id)
    $sameLogon = $facts.SameLogon($shellToken)
    $sample = [ordered]@{
        il = $facts.il; sameUser = $facts.sameUser; sameShellLogon = $sameLogon
        adminEnabled = $facts.adminEnabled; adminDenyOnly = $facts.adminDenyOnly
        unsplit = $facts.unsplit; otherPrivilegesEnabled = $facts.otherPrivilegesEnabled
    }
    if ($role -eq 'node') { $report.tokens.node += $sample } else { $report.tokens[$role] = $sample }
    if (!$facts.sameUser -or $facts.adminEnabled) { throw "Unexpected account or admin rights in $role" }
    if ($facts.il -ge 8192 -and $facts.il -lt 12288) { return }
    # An unsplit high-integrity shell can require the same IL for icon registration.
    if ($facts.il -ne 12288 -or $shellToken.il -ne 12288 -or !$shellToken.unsplit -or !$sameLogon -or
        !$facts.unsplit -or !$facts.adminDenyOnly -or $facts.otherPrivilegesEnabled) {
        throw "Unexpected integrity or privileges in $role"
    }
}

try {
    Record-Stage 'clean'
    Assert-Clean
    if ((Test-Path 'HKLM:\Software\ivoraige\Install') -or (Test-Path "$env:LOCALAPPDATA\ivoraige") -or
        $env:IVORAIGE_DATA_DIR) { throw 'Use a clean guest' }
    Initialize-WizardControls
    . Open-Wizard 'first'
    if (!(Wait-For 8 { (Read-Visible 'TNewPathEdit') -eq $install })) { throw 'Unexpected default install location' }
    Assert-Clean
    Press 'Next'

    Record-Stage 'defaults'
    $list = Wait-List $labels.desktop
    Assert-Option $labels.desktop 1
    Assert-Option $labels.web 0
    Assert-Option $labels.tray 1
    Save-WizardPage 'choices'
    Press 'Next'
    $list = Wait-List $labels.start
    Assert-Option $labels.start 1
    Assert-Option $labels.path 0
    Assert-Option $labels.login 0
    Save-WizardPage 'tasks'
    Assert-Option $labels.icon 0 -toggle:(!$Explorer)
    Press 'Next'
    $report.defaults = Read-Summary $true

    if (!$Explorer) {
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
    }
    $report.cleanBeforeInstall = $true

    Record-Stage 'install'
    Press 'Install'
    $list = Wait-List $labels.open 180
    Record-Stage 'finish'
    Save-WizardPage 'finish'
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
    if ($Explorer -and (Test-Path -LiteralPath $shortcut)) { throw 'Unexpected desktop shortcut' }
    $shortcuts = if ($Explorer) { $menu } else { $menu, $shortcut }
    foreach ($link in $shortcuts) {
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
    $shellToken = [SetupJourney]::InspectToken([SetupJourney]::ShellPid())
    $report.tokens = [ordered]@{
        shell = @{ il = $shellToken.il; sameUser = $shellToken.sameUser; unsplit = $shellToken.unsplit }
        node = @()
    }
    if (!$shellToken.sameUser) { throw 'Shell account mismatch' }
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

    Record-Stage 'close-workbench'
    $previous = $window.MainWindowHandle
    if (!$window.CloseMainWindow() -or !(Wait-For 12 { $window.HasExited -or [SetupJourney]::Hidden($previous) })) {
        throw 'First workbench did not close'
    }
    $report.workbenchExited = $window.HasExited
    Record-Stage 'tray-reopen'
    $report.trayReopen = [SetupJourney]::TrayOpen($tray[0].Id, $true, $true)
    if ($report.trayReopen -ne 'available') { throw 'Unable to open workbench from tray' }
    $reopened = Wait-For 35 { Get-DesktopWindow }
    if (!$reopened -or !(Test-Page $reopened)) { throw 'No paired page after tray open' }
    $icons = @(Get-InstalledProcesses | Where-Object Name -eq 'ivoraige-tray')
    if ($tray[0].HasExited -or $icons.Count -ne 1 -or $icons[0].Id -ne $tray[0].Id) {
        throw 'Tray was lost or duplicated during reopen'
    }
    $report.pairedAgain = $true
    if ($Explorer) {
        Change-Desktop 1
        Change-Desktop 0
    }
    $report.success = $true
    Record-Stage 'done'
} catch {
    $report.failedAt = $_.InvocationInfo.ScriptLineNumber
    $report.errorType = $_.Exception.GetType().Name
    if ($report.errorType -eq 'MethodInvocationException') {
        $report.hresult = $_.Exception.GetBaseException().HResult
        $report.failure = $_.Exception.GetBaseException().GetType().Name
    }
    if ($_.Exception.GetType().Name -eq 'RuntimeException') { $report.reason = $_.Exception.Message }
    [IO.File]::WriteAllText($output, ($report | ConvertTo-Json -Depth 4))
    exit 1
}
