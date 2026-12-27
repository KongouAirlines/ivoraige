# SPDX-License-Identifier: MIT
# Windows Sandbox only. Launch the extracted public kit exactly as a user would.
using namespace System.Windows.Automation
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Results)

$ErrorActionPreference = 'Stop'
if ([Environment]::UserName -ne 'WDAGUtilityAccount') { throw 'Windows Sandbox guest required' }

$program = Join-Path $env:LOCALAPPDATA 'ivoraige-program'
$report = [ordered]@{
    stage = 'probe'; failureStage = $null; probeLine = $null
    desktopSelected = $null; traySelected = $null; installed = $null; activeVariant = $null
    desktopExe = $null; webFiles = $null; trayExe = $null; webView2 = $null
    desktopProcessSeen = $null; trayActionBefore = $null
    cliExit = $null; ownerPermissionsUnverified = $null
    repairResult = $null; repairRevisionChanged = $null; repairSlotChanged = $null; oldTrayResident = $null
    repairVariant = $null; repairFilesReady = $null
    openClicked = $null; setupClosed = $null; windowVisible = $null; pageReady = $null
    hostGeneration = $null; pairingFailed = $null; windowClosed = $null
    trayMatchesActive = $null; trayOpenAvailable = $null; trayAction = $null
    reopenedVisible = $null; reopenedReady = $null; maintenance = $null
}

function Save-Stage($stage) {
    $report.stage = $stage
    [IO.File]::WriteAllText((Join-Path $Results 'journey.json'), ($report | ConvertTo-Json))
}

function Wait-For($seconds, [scriptblock]$read) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        try {
            $result = & $read
            if ($result) { return $result }
        } catch [ElementNotAvailableException] { } # A control changed while reading.
        Start-Sleep -Milliseconds 250
    } while ($timer.Elapsed.TotalSeconds -lt $seconds)
}

function Find-Control($process, $type, $pattern) {
    $process.Refresh()
    if ($process.HasExited) { return }
    $window = $process.MainWindowHandle
    if (![SetupJourney]::Visible($window)) { return }
    $root = [AutomationElement]::FromHandle($window)
    $condition = [PropertyCondition]::new([AutomationElement]::ControlTypeProperty, $type)
    foreach ($item in $root.FindAll([TreeScope]::Descendants, $condition)) {
        $info = $item.Current
        if (!$info.IsEnabled -or $info.IsOffscreen) { continue }
        $value = $info.Name
        if ($type -eq [ControlType]::ComboBox) {
            $value += ' ' + $item.GetCurrentPropertyValue([ValuePattern]::ValueProperty)
        }
        if ($value.Trim() -match $pattern) { return $item }
    }
}

function Invoke-Control($item) {
    $item.GetCurrentPattern([InvokePattern]::Pattern).Invoke()
}

function Start-Kit {
    Start-Process -FilePath $Setup -WorkingDirectory (Split-Path -Parent $Setup) -PassThru
}

function Get-DesktopWindow {
    foreach ($app in Get-Process -Name ivoraige-desktop -ErrorAction SilentlyContinue) {
        if ($app.Path -ne $desktop) { continue }
        if ($report.stage -in 'open', 'window') { $report.desktopProcessSeen = $true }
        if ([SetupJourney]::Visible($app.MainWindowHandle)) { return $app }
    }
}

function Test-Page($app) {
    # A usable welcome page requires a paired session and loaded capabilities.
    $first = Wait-For 25 {
        if (Find-Control $app ([ControlType]::Text) '^(Local authorization required|需要本机授权)$') { return 'pairing' }
        $skip = Find-Control $app ([ControlType]::Button) '^(Skip setup|跳过设置)$'
        if ($skip) { return $skip }
        if (Find-Control $app ([ControlType]::Hyperlink) '^(New project|新建项目)$') { return 'ready' }
    }
    if (!$first) { return $false }
    $report.webView2 = $true
    if ($first -is [string] -and $first -eq 'pairing') {
        $report.pairingFailed = $true
        return $false
    }
    if ($null -eq $report.pairingFailed) { $report.pairingFailed = $false }
    if ($first -is [string]) { return $true }
    Invoke-Control $first
    return [bool](Wait-For 15 { Find-Control $app ([ControlType]::Hyperlink) '^(New project|新建项目)$' })
}

function Get-WebViewRuntime {
    # The clean x64 guest uses Evergreen. Don't infer absence from a window timeout.
    try {
        foreach ($key in 'HKLM:\SOFTWARE\WOW6432Node\Microsoft', 'HKCU:\SOFTWARE\Microsoft') {
            $clients = "$key\EdgeUpdate\Clients"
            if (!(Test-Path -LiteralPath $clients)) { continue }
            foreach ($client in Get-ChildItem -LiteralPath $clients) {
                if ($client.GetValue('name') -eq 'Microsoft Edge WebView2 Runtime' -and
                    [version]$client.GetValue('pv') -gt [version]'0.0.0.0') { return $true }
            }
        }
        foreach ($base in [Environment]::GetFolderPath('ProgramFilesX86'), $env:LOCALAPPDATA) {
            if (Test-Path "$base\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe") { return $null }
        }
        return $false
    } catch { return $null }
}

function Test-PayloadFiles([string[]]$paths) {
    $ready = $true
    foreach ($path in $paths) {
        try {
            $file = Get-Item -LiteralPath $path -ErrorAction Stop
            if ($file.PSIsContainer -or $file.Length -le 0) { return $false }
        } catch [System.Management.Automation.ItemNotFoundException] { return $false }
        catch { $ready = $null }
    }
    return $ready
}

function Get-ActiveRelease($active) {
    if ($active.id -isnot [string] -or $active.id -cnotmatch '^release-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') { return }
    $slot = Join-Path $program $active.id
    $web = "$slot\app\dist\web"
    $desktop = "$slot\app\dist\native\ivoraige-desktop.exe"
    $variant = if ($active.variant -is [string] -and $active.variant -cin 'desktop', 'web', 'core') { $active.variant }
    [pscustomobject]@{
        id = $active.id; variant = $variant; slot = $slot; desktop = $desktop
        desktopExe = Test-PayloadFiles $desktop
        trayExe = Test-PayloadFiles "$slot\ivoraige-tray.exe"
        webFiles = Test-PayloadFiles @("$web\app.js", "$web\app.css", "$web\index.html")
    }
}

function Test-OldTray($oldPath) {
    # A new process can still run the previous release. Check every path, even after a match.
    try {
        $found = $false
        foreach ($instance in Get-Process -Name 'ivoraige-tray*' -ErrorAction Stop) {
            if (!$instance.ProcessName) { return $null }
            if ($instance.ProcessName -ne 'ivoraige-tray') { continue }
            $path = $instance.Path
            if ([string]::IsNullOrWhiteSpace($path)) { return $null }
            if ($path -eq $oldPath) { $found = $true }
        }
        return $found
    } catch { return $null }
}

function Read-Generation {
    # The guest's single resident discovery record can disappear during startup or shutdown.
    try {
        $records = @(Get-ChildItem -LiteralPath "$env:LOCALAPPDATA\ivoraige-host" -Filter 'host-*.json' -File)
        if ($records.Count -ne 1) { return }
        $hostRecord = Get-Content -LiteralPath $records[0].FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($hostRecord.lifetime -eq 'resident' -and $hostRecord.generation -as [guid]) {
            $report.hostGeneration = ([guid]$hostRecord.generation).ToString()
        }
    } catch { return }
}

try {
    Save-Stage 'probe'
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    Add-Type -Path (Join-Path $PSScriptRoot 'setup-journey-windows.cs')
    if (Test-Path -LiteralPath $program) { throw 'Clean guest required' }

    Save-Stage 'install'
    $installer = Start-Kit
    $install = Wait-For 45 { Find-Control $installer ([ControlType]::Button) '^(Install|开始安装)$' }
    if (!$install) { throw 'Install unavailable' }
    # This kit bundles the tray with every workbench. Never change an incorrect default.
    $choice = Wait-For 5 { Find-Control $installer ([ControlType]::ComboBox) 'Desktop|桌面工作台|Web|Tray only|仅托盘' }
    if ($choice) {
        $report.desktopSelected = [bool](Find-Control $installer ([ControlType]::ComboBox) 'Desktop|桌面工作台')
        $report.traySelected = $true
        if (!$report.desktopSelected) { throw 'Unexpected workbench default' }
    }
    Invoke-Control $install
    Save-Stage 'install'
    $open = Wait-For 120 { Find-Control $installer ([ControlType]::Button) '^(Open ivoraige|打开 ivoraige)$' }
    $receipt = Join-Path $program 'installation.json'
    $report.installed = Test-Path -LiteralPath $receipt -PathType Leaf
    if (!$report.installed) { throw 'Missing installation' }
    $initial = Get-Content -LiteralPath $receipt -Raw -Encoding UTF8 | ConvertFrom-Json
    $active = Get-ActiveRelease $initial.active
    if (!$active) { throw 'Missing active release' }
    $slot = $active.slot
    $desktop = $active.desktop
    $report.activeVariant = $active.variant
    $report.desktopExe = $active.desktopExe
    $report.trayExe = $active.trayExe
    $report.webFiles = $active.webFiles
    $report.webView2 = Get-WebViewRuntime

    Save-Stage 'open'
    if (!$open) { throw 'Desktop finish button unavailable' }
    $opening = [Diagnostics.Stopwatch]::StartNew()
    Invoke-Control $open
    $report.desktopProcessSeen = $false
    $ack = Wait-For 8 {
        [void](Get-DesktopWindow)
        $installer.HasExited -or ((Find-Control $installer ([ControlType]::Button) '^(Close|关闭)$') -and
            !(Find-Control $installer ([ControlType]::Button) '^(Open later|稍后打开)$'))
    }
    if ($ack) { $report.openClicked = $true }

    Save-Stage 'window'
    # Allow for the tray's 40 s bridge wait. Never close setup to make the desktop appear.
    $app = Wait-For (50 - $opening.Elapsed.TotalSeconds) { Get-DesktopWindow }
    $report.setupClosed = $installer.HasExited -or ![SetupJourney]::Visible($installer.MainWindowHandle)
    $report.windowVisible = [bool]$app
    Read-Generation
    if ($app) {
        Save-Stage 'page'
        $report.pageReady = Test-Page $app
        if ($report.pageReady) { Read-Generation }
    }

    Save-Stage 'tray'
    $tray = Wait-For 10 { Get-Process -Name ivoraige-tray -ErrorAction SilentlyContinue }
    if ($tray -and @($tray).Count -eq 1) {
        $report.trayMatchesActive = $tray.Path -eq "$slot\ivoraige-tray.exe"
        if ($report.trayMatchesActive) {
            $report.trayActionBefore = [SetupJourney]::TrayOpen($tray.Id, $false, $false)
            Save-Stage 'tray'
            [void](Wait-For 10 {
                $report.trayAction = [SetupJourney]::TrayOpen($tray.Id, $true, $false)
                $report.trayAction -in 'available', 'install', 'disabled'
            })
            if ($report.trayAction -ne 'unknown') { $report.trayOpenAvailable = $report.trayAction -eq 'available' }
        }
    } elseif (!$tray) { $report.trayOpenAvailable = $false }
    if (!$installer.HasExited) { [void]$installer.CloseMainWindow() }
    if ($app -and !$app.HasExited) {
        Save-Stage 'close'
        if ($app.CloseMainWindow()) { $report.windowClosed = [bool](Wait-For 10 { !(Get-DesktopWindow) }) }
    }
    if ($report.trayOpenAvailable -and $report.windowClosed) {
        Save-Stage 'reopen'
        if (Wait-For 8 { [SetupJourney]::TrayOpen($tray.Id, $false, $true) -eq 'available' }) {
            $reopened = Wait-For 30 { Get-DesktopWindow }
            $report.reopenedVisible = [bool]$reopened
            if ($reopened) { $report.reopenedReady = Test-Page $reopened }
        }
    }

    Save-Stage 'maintenance'
    $again = Start-Kit
    $repair = '^(Apply / repair|应用选择或修复)$'
    $action = Wait-For 45 { Find-Control $again ([ControlType]::Button) '^(Install|开始安装|Apply / repair|应用选择或修复)$' }
    if (!$action) { throw 'Setup did not offer an action' }
    $report.maintenance = $action.Current.Name.Trim() -match $repair
    if ($report.maintenance) {
        Save-Stage 'maintenance'
        Invoke-Control $action
        $report.repairResult = Wait-For 120 {
            if (Find-Control $again ([ControlType]::Button) '^(Open ivoraige|打开 ivoraige)$') { return 'applied' }
            $notice = Find-Control $again ([ControlType]::Text) '^(Close the app|请退出工作台|Permission denied|权限不足|Cannot apply|操作未完成|Version or download|版本或下载量|Cancelled|已取消|Move unrelated|程序目录中有额外)'
            if ($notice) {
                switch -Regex ($notice.Current.Name) {
                    '^(Close the app|请退出工作台)' { return 'close-required' }
                    '^(Permission denied|权限不足)' { return 'permission' }
                    '^(Cannot apply|操作未完成)' { return 'generic' }
                    default { return 'other' }
                }
            }
        }
        if (!$report.repairResult) { $report.repairResult = 'unknown' }
        $updated = Get-Content -LiteralPath $receipt -Raw -Encoding UTF8 | ConvertFrom-Json
        if (($initial.revision -as [guid]) -and ($updated.revision -as [guid])) {
            $report.repairRevisionChanged = $updated.revision -ne $initial.revision
        }
        $repaired = Get-ActiveRelease $updated.active
        if ($repaired) {
            $report.repairSlotChanged = $repaired.id -ne $active.id
            $report.repairVariant = $repaired.variant
            $files = @($repaired.desktopExe, $repaired.trayExe, $repaired.webFiles)
            if ($false -in $files) { $report.repairFilesReady = $false }
            elseif ($null -notin $files) { $report.repairFilesReady = $true }
        }
        if ($report.repairSlotChanged) {
            Start-Sleep -Seconds 5
            $report.oldTrayResident = Test-OldTray "$slot\ivoraige-tray.exe"
        }
    }
    if ($report.repairResult -ne 'unknown') { [void]$again.CloseMainWindow() }
    # Keep this independent check after all GUI actions. Do not let a CLI
    # invocation start an owner before the failure or influence the repair.
    if (!$report.windowVisible -or !$report.pageReady) {
        Save-Stage 'probe'
        $cli = Join-Path $program 'ivoraige-cli.exe'
        if (Test-Path -LiteralPath $cli -PathType Leaf) {
            $start = [Diagnostics.ProcessStartInfo]::new($cli, 'documents --json')
            $start.UseShellExecute = $false
            $start.CreateNoWindow = $true
            $start.RedirectStandardOutput = $true
            $command = [Diagnostics.Process]::Start($start)
            try {
                $output = $command.StandardOutput.ReadToEndAsync()
                if ($command.WaitForExit(20000)) {
                    $report.cliExit = $command.ExitCode
                    if ($command.ExitCode -eq 3) {
                        $errorBody = ($output.Result | ConvertFrom-Json).error
                        $report.ownerPermissionsUnverified = $errorBody.code -eq 'PRECONDITION_FAILED' -and
                            $errorBody.details.reason -eq 'owner-permissions-unverified'
                    }
                }
            } finally { $command.Dispose() }
        }
    }
    Save-Stage 'done'
} catch {
    $report.failureStage = $report.stage
    $report.probeLine = $_.InvocationInfo.ScriptLineNumber
    Save-Stage $report.stage
    exit 1
}
