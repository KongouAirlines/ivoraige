# SPDX-License-Identifier: MIT
# Sample an already running installation in a clean guest. BrowserPid is the
# isolated Edge window's live process, not the short-lived browser opener.
param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$Out,
    [int]$BrowserPid = 0
)

$ErrorActionPreference = 'Stop'
if ([Environment]::UserName -ne 'WDAGUtilityAccount' -or ![Environment]::Is64BitProcess -or
    @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.NetworkInterfaceType -ne 'Loopback' -and $_.OperationalStatus -eq 'Up'
    }).Count) { throw 'A disconnected 64-bit Windows Sandbox guest is required' }
if ($Out -notmatch '^[A-Z]:\\.+\.json$' -or (Test-Path -LiteralPath $Out)) { throw 'New local JSON file required' }

$root = Join-Path $env:LOCALAPPDATA 'Programs\ivoraige\'
$filter = "Name LIKE 'ivoraige%.exe' OR Name='node.exe' OR Name='msedgewebview2.exe'"
if ($Name -eq 'web' -and !$BrowserPid) { throw 'Pass the visible Edge process ID for a web sample' }
if ($BrowserPid) {
    $browser = Get-Process -Id $BrowserPid
    if ($browser.ProcessName -ne 'msedge' -or $browser.MainWindowHandle -eq [IntPtr]::Zero) {
        throw 'Expected an isolated Edge window'
    }
    $filter += " OR Name='msedge.exe'"
}
$fields = 'Name','ProcessId','ParentProcessId','CreationDate','ExecutablePath',
          'PrivatePageCount','WorkingSetSize','KernelModeTime','UserModeTime'

function Read-Sample {
    # Process parents first, and keep an already identified child if it
    # outlives its parent. Never query command lines or export local paths.
    $current = @{}
    $candidates = Get-CimInstance Win32_Process -Filter $filter -Property $fields
    $at = $clock.Elapsed.TotalSeconds
    $utc = [DateTime]::UtcNow.ToString('o')
    foreach ($item in ($candidates | Sort-Object CreationDate)) {
        $id = [int]$item.ProcessId
        $parent = [int]$item.ParentProcessId
        $started = $item.CreationDate.ToUniversalTime().ToString('o')
        $owner = $current[$parent]
        $group = $null
        if ($item.ExecutablePath -and $item.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
            $group = 'app'
        } elseif ($id -eq $BrowserPid -and $item.Name -eq 'msedge.exe') {
            $group = 'browser'
        } elseif ($previous[$id] -and $previous[$id].startedUtc -eq $started) {
            $group = $previous[$id].group
        } elseif ($owner -and $item.Name -eq 'msedgewebview2.exe' -and $owner.group -in 'app','webview2') {
            $group = 'webview2'
        } elseif ($owner -and $item.Name -eq 'msedge.exe' -and $owner.group -eq 'browser') {
            $group = 'browser'
        }
        if (!$group) { continue }
        if ($null -in @($item.PrivatePageCount, $item.WorkingSetSize, $item.KernelModeTime, $item.UserModeTime)) {
            throw 'Resource counter unavailable'
        }
        $current[$id] = [pscustomobject]@{
            pid = $id; parentPid = $parent; startedUtc = $started; name = $item.Name; group = $group
            privateBytes = $item.PrivatePageCount; workingSetBytes = $item.WorkingSetSize
            cpuMs = ($item.UserModeTime + $item.KernelModeTime) / 10000.0
        }
    }
    if ($BrowserPid -and (!$current[$BrowserPid] -or $browser.HasExited)) { throw 'Isolated Edge exited' }
    $previous.Clear()
    foreach ($id in $current.Keys) { $previous[$id] = $current[$id] }
    [pscustomobject]@{
        atUtc = $utc; seconds = $at; processes = @($current.Values | Sort-Object pid)
        privateBytes = ($current.Values | Measure-Object privateBytes -Sum).Sum
        workingSetBytes = ($current.Values | Measure-Object workingSetBytes -Sum).Sum
    }
}

$previous = @{}
$clock = [Diagnostics.Stopwatch]::StartNew()
$samples = @(Read-Sample)
$stable = $samples[0].processes.Count -gt 0
for ($i = 1; $i -lt 3; $i++) {
    Start-Sleep -Seconds 5
    $samples += Read-Sample
    if ($previous.Count -ne $samples[0].processes.Count) { $stable = $false }
    foreach ($item in $samples[0].processes) {
        if (!$previous[$item.pid] -or $previous[$item.pid].startedUtc -ne $item.startedUtc) { $stable = $false }
    }
}
# CPU is cumulative process time over the measured wall interval. An unmatched
# snapshot cannot account for short-lived processes, so leave the rate unknown.
$elapsed = $samples[-1].seconds - $samples[0].seconds
$cpu = $null
if ($stable) {
    $first = ($samples[0].processes | Measure-Object cpuMs -Sum).Sum
    $last = ($samples[-1].processes | Measure-Object cpuMs -Sum).Sum
    $cpu = 100 * ($last - $first) / ($elapsed * 1000)
}
$result = [ordered]@{
    name = $Name; stable = $stable; elapsedSeconds = $elapsed
    cpuOneCorePercent = $cpu; samples = $samples
}
[IO.File]::WriteAllText($Out, ($result | ConvertTo-Json -Depth 6))
