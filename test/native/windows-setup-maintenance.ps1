# SPDX-License-Identifier: MIT
# Offline Windows Sandbox only. Use ExistingLogin for this test and the
# built-in System context for a waiting Node process in a different session.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Results)

$ErrorActionPreference = 'Stop'
if ([Environment]::UserName -ne 'WDAGUtilityAccount' -or ![Environment]::Is64BitProcess -or
    !([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator) -or
    @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.NetworkInterfaceType -ne 'Loopback' -and $_.OperationalStatus -eq 'Up'
    }).Count) { throw 'Disconnected elevated 64-bit Windows Sandbox guest required' }
if ($Setup -notmatch '^[A-Z]:\\.+\.exe$' -or !(Test-Path -LiteralPath $Setup -PathType Leaf) -or
    $Results -notmatch '^[A-Z]:\\' -or $env:IVORAIGE_DATA_DIR) { throw 'Use local guest paths' }
$root = Join-Path $env:ProgramFiles 'ivoraige'
$arp = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ivoraige_is1'
$reg = 'HKLM:\Software\ivoraige\Install'
$receipt = Join-Path $root 'maintenance\installation.json'
$output = Join-Path $Results 'maintenance.json'
$state = [ordered]@{ stage = 'preflight'; success = $false; exits = [ordered]@{} }
if ((Test-Path $output) -or (Test-Path $root) -or (Test-Path $arp) -or
    (Test-Path $reg) -or (Test-Path 'HKCU:\Software\ivoraige\Install')) { throw 'Fresh guest required' }
[void][IO.Directory]::CreateDirectory($Results)
$work = 'C:\ivoraige-maintenance-' + [guid]::NewGuid().ToString('N')
if (Test-Path -LiteralPath $work) { throw 'New work directory required' }
[void][IO.Directory]::CreateDirectory($work)
$release = 'C:\ivoraige-maintenance-ready'
if (Test-Path $release) { throw 'Fresh guest required' }
$PIDSession = (Get-Process -Id $PID).SessionId

function Record-Stage($name) {
    $state.stage = $name
    [IO.File]::WriteAllText($output, ($state | ConvertTo-Json -Depth 5))
}
function Read-State {
    $value = [IO.File]::ReadAllText($receipt) | ConvertFrom-Json
    $registration = Get-ItemProperty -LiteralPath $reg
    if ($value.scope -ne 'machine' -or $value.format -ne 2 -or $value.revision -ne $registration.Revision -or
        $value.installId -ne $registration.InstallId -or $registration.InstallLocation -ne $root -or
        $value.active.id -notmatch '^\d+\.\d+\.\d+-[0-9a-f]{12}$' -or
        (Test-Path "$root\maintenance\change.json")) { throw 'Unexpected machine installation' }
    return $value
}
function Invoke-Package($name, $file, $options, [switch]$blocked) {
    if ($blocked) { $expected = (Read-State).revision }
    Record-Stage $name
    $log = Join-Path $work ($name + '.log')
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $file
    $start.Arguments = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LANG=en /LOG="' + $log + '" ' + $options
    $start.UseShellExecute = $false
    $start.WorkingDirectory = $work
    $process = [Diagnostics.Process]::Start($start)
    if (!$process.WaitForExit(150000)) { throw 'Maintenance timed out' }
    $state.exits[$name] = $process.ExitCode
    if ($blocked) {
        if (!$process.ExitCode -or ![IO.File]::ReadAllText($log).Contains('ivoraige is still in use') -or
            (Read-State).revision -ne $expected) { throw 'Did not safely reject occupancy' }
    } elseif ($process.ExitCode) { throw 'Unexpected exit status' }
}

try {
    Invoke-Package 'install' $Setup '/ALLUSERS /COMPONENTS=base /TASKS=""'
    $original = Read-State
    $node = Join-Path "$root\versions\$($original.active.id)" 'runtime\node.exe'
    $entry = Get-ItemProperty -LiteralPath $arp
    $uninstall = $entry.UninstallString.Trim('"')
    if ($entry.ModifyPath -ne ('"' + $root + '\maintenance\ivoraige-setup.exe" /ALLUSERS') -or
        $uninstall -ne "$root\maintenance\unins000.exe") { throw 'Missing scoped maintenance command' }
    $options = '/ALLUSERS /ACTION=modify /COMPONENTS=base,web /TASKS=startmenu'
    Record-Stage 'other-user'
    # The companion process uses Sandbox's separate built-in identity. No
    # account creation, passwords, other profiles, or force-stop are needed.
    for ($i = 0; $i -lt 600; $i++) {
        $client = Get-Process -Name node -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq $node -and $_.SessionId -ne $PIDSession }
        if ($client) { break }
        Start-Sleep -Milliseconds 250
    }
    if (@($client).Count -ne 1 -or !$client) { throw 'Expected a second session using this installation' }
    $null = $client.Handle
    $state.distinctSession = $true
    Invoke-Package 'occupied' $Setup $options -blocked
    if ($client.HasExited) { throw 'Stopped another user' }
    [IO.File]::WriteAllText($release, 'finish')
    if (!$client.WaitForExit(20000) -or $client.ExitCode) { throw 'Client did not finish' }
    $state.otherUserUnaffected = $true
    $lock = [IO.File]::Open($node, 'Open', 'Read', 'Read')
    try { Invoke-Package 'locked' $Setup $options -blocked } finally { $lock.Dispose() }
    $keep = Join-Path $root 'unrelated.txt'
    [IO.File]::WriteAllText($keep,'keep')
    Invoke-Package 'modify' $Setup $options
    $changed = Read-State
    if ($changed.installId -ne $original.installId -or $changed.revision -eq $original.revision -or
        !$changed.active.entries.web -or $changed.active.entries.desktop -or $changed.active.entries.tray -or
        (Test-Path $node)) { throw 'Wrong machine modification' }
    # A non-executable asset can be held without delete sharing just as a
    # running binary can. Neither operation may partly remove the program.
    $version = "$root\versions\$($changed.active.id)"
    $pageLock = [IO.File]::Open("$version\app\dist\web\app.js", 'Open', 'Read', 'Read')
    try {
        Invoke-Package 'locked-remove' $uninstall '' -blocked
        Invoke-Package 'locked-repair' $Setup '/ALLUSERS /ACTION=repair' -blocked
        if (!(Test-Path -LiteralPath "$version\runtime\node.exe") -or
            !(Test-Path -LiteralPath "$root\ivoraige-cli.exe") -or !(Test-Path -LiteralPath $arp) -or
            !(Test-Path -LiteralPath "$version\app\dist\web\index.html")) { throw 'Partial deletion while occupied' }
    } finally { $pageLock.Dispose() }
    $web = 'app\dist\web\index.html'
    [IO.File]::Delete((Join-Path "$root\versions\$($changed.active.id)" $web))
    Invoke-Package 'repair' $Setup '/ALLUSERS /ACTION=repair'
    $repaired = Read-State
    if ($repaired.installId -ne $original.installId -or $repaired.revision -eq $changed.revision -or
        !$repaired.active.entries.web -or !(Test-Path (Join-Path "$root\versions\$($repaired.active.id)" $web))) {
        throw 'Failed to restore Web resources'
    }
    $environment = Get-Item -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
    $raw = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames
    $pathBefore = $environment.GetValue('Path', $null, $raw)
    Invoke-Package 'add-path' $Setup '/ALLUSERS /ACTION=modify /TASKS=addpath'
    if (!(Get-ItemProperty -LiteralPath $reg).PathAdded -or
        !$environment.GetValue('Path', '', $raw).EndsWith("$root\bin")) { throw 'PATH was not added' }
    Invoke-Package 'remove' $uninstall ''
    if ($environment.GetValue('Path', $null, $raw) -cne $pathBefore) { throw 'Added PATH entry leaked' }
    for ($i = 0; $i -lt 40 -and (Test-Path "$root\maintenance"); $i++) { Start-Sleep -Milliseconds 250 }
    if ((Test-Path $reg) -or (Test-Path $arp) -or [IO.File]::ReadAllText($keep) -ne 'keep' -or
        [IO.Directory]::GetFileSystemEntries($root).Count -ne 1) { throw 'Uninstall changed unrelated files' }
    $state.success = $true
    Record-Stage 'done'
} catch {
    $state.line = $_.InvocationInfo.ScriptLineNumber
    $state.errorType = $_.Exception.GetType().Name
    if ($state.errorType -eq 'RuntimeException') { $state.reason = $_.Exception.Message }
    Record-Stage $state.stage
    throw
} finally {
    if (![IO.File]::Exists($release)) { [IO.File]::WriteAllText($release, 'finish') }
}
