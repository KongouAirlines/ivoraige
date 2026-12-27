# SPDX-License-Identifier: MIT
# UI Automation controls shared by the original setup journey and the installed entry test.
using namespace System.Windows.Automation
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Path (Join-Path $PSScriptRoot 'setup-journey-windows.cs')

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
