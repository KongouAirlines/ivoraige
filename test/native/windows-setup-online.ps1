# SPDX-License-Identifier: MIT
# Use a clean, disconnected Windows Sandbox and the matching full test channel.
# Online uses http://127.0.0.1:19876/current.json. Offline must make no requests.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Channel,
      [Parameter(Mandatory)][string]$Results, [switch]$Machine, [switch]$Offline)

$ErrorActionPreference = 'Stop'
if ([Environment]::UserName -ne 'WDAGUtilityAccount' -or ![Environment]::Is64BitProcess -or
    @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.NetworkInterfaceType -ne 'Loopback' -and $_.OperationalStatus -eq 'Up'
    }).Count) { throw 'A disconnected 64-bit Windows Sandbox guest is required' }
if ($Setup -notmatch '^[A-Z]:\\.+\.exe$' -or !(Test-Path -LiteralPath $Setup -PathType Leaf) -or
    $Channel -notmatch '^[A-Z]:\\' -or $Results -notmatch '^[A-Z]:\\' -or $env:IVORAIGE_DATA_DIR) {
    throw 'Use local guest paths and the default data directory'
}
$kind = if ($Offline) { 'offline' } else { 'online' }
$scope = if ($Machine) { 'machine' } else { 'user' }
$option = if ($Machine) { '/ALLUSERS' } else { '/CURRENTUSER' }
$output = Join-Path $Results $(if ($Machine) { "$kind-machine.json" } else { "$kind.json" })
if (Test-Path -LiteralPath $output) { throw 'Fresh results required' }
[void][IO.Directory]::CreateDirectory($Results)
$root = if ($Machine) { Join-Path $env:ProgramFiles 'ivoraige' } else { Join-Path $env:LOCALAPPDATA 'Programs\ivoraige' }
$data = Join-Path $env:LOCALAPPDATA 'ivoraige'
$hive = if ($Machine) { 'HKLM:' } else { 'HKCU:' }
$reg = "$hive\Software\ivoraige\Install"
$arp = "$hive\Software\Microsoft\Windows\CurrentVersion\Uninstall\ivoraige_is1"
$report = [ordered]@{ success = $false; stage = 'preflight'; installed = 0; runs = [ordered]@{} }
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 19876)

function Record-Stage($name) {
    $report.stage = $name
    [IO.File]::WriteAllText($output, ($report | ConvertTo-Json -Depth 7))
}

function Assert-Clean {
    $other = if ($Machine) { 'HKCU:' } else { 'HKLM:' }
    foreach ($key in $reg, $arp, $reg.Replace($hive, $other), $arp.Replace($hive, $other), $data) {
        if (Test-Path -LiteralPath $key) { throw 'Unexpected registration or user data' }
    }
    if ((Test-Path -LiteralPath $root) -and @(Get-ChildItem -LiteralPath $root -Force).Count) {
        throw 'Installation files left behind'
    }
}

# One request at a time, always close. Never form a path using request text.
function Send-Response($client, $run, $fault) {
    try {
        $client.ReceiveTimeout = 5000
        $client.SendTimeout = 15000
        $stream = $client.GetStream()
        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::ASCII)
        $line = $reader.ReadLine()
        if (!$line) { return }
        $id = 'unexpected'
        $method = 'other'
        if ($line -cmatch '^(GET|HEAD) /([A-Za-z0-9._-]+) HTTP/1\.[01]$') {
            $method = $Matches[1]
            if ($names.ContainsKey($Matches[2])) { $id = $names[$Matches[2]] }
        }
        for ($i = 0; $reader.ReadLine(); $i++) {
            if ($i -ge 64) { throw 'Too many request headers' }
        }
        $missing = $id -eq 'unexpected' -or ($fault -eq 'missing' -and $id -eq 'runtime')
        $status = if ($missing) { '404 Not Found' } else { '200 OK' }
        $size = if ($missing) { 0 } else { $files[$id].Length }
        $header = "HTTP/1.1 $status`r`nConnection: close`r`nCache-Control: no-store`r`nContent-Length: $size`r`nContent-Type: application/octet-stream`r`n`r`n"
        $bytes = [Text.Encoding]::ASCII.GetBytes($header)
        $stream.Write($bytes, 0, $bytes.Length)
        $sent = 0
        if ($method -eq 'GET' -and !$missing) {
            if ($fault -eq 'signature' -and $id -eq 'catalog') {
                $stream.Write($tampered, 0, $tampered.Length)
            } else {
                $source = $files[$id].OpenRead()
                try { $source.CopyTo($stream) } finally { $source.Dispose() }
            }
            $sent = $size
        }
        $run.requests += @{ method = $method; asset = $id; status = [int]$status.Substring(0,3); bytes = $sent }
    } finally {
        $client.Close()
    }
}

function Invoke-Guest($file, $options, $run, $fault) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $file
    $start.Arguments = "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART $options"
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WindowStyle = 'Hidden'
    $start.WorkingDirectory = $env:TEMP
    $process = [Diagnostics.Process]::Start($start)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        while (!$process.WaitForExit(25)) {
            if ($timer.Elapsed.TotalSeconds -gt 240) { throw 'Guest operation timed out' }
            if ($listener.Pending()) { Send-Response $listener.AcceptTcpClient() $run $fault }
        }
        return $process.ExitCode
    } finally {
        $process.Dispose()
    }
}

# Start from an installed command-line copy, through the exact ARP command.
# Count actual GETs rather than relying on the wizard's download estimate.
function Test-Management($installed) {
    $manager = "$root\maintenance\ivoraige-setup.exe"
    $command = (Get-ItemProperty -LiteralPath $arp).ModifyPath
    if ($command -ne ('"' + $manager + '" /CURRENTUSER') -or !(Test-Path -LiteralPath $manager)) {
        throw 'Missing registered maintenance command'
    }
    foreach ($case in 'add-web','remove-web','changed-file','repair') {
        Record-Stage $case
        $run = [ordered]@{ requests = @(); passed = $false }
        $report.runs[$case] = $run
        $options = '/CURRENTUSER /LANG=en /ACTION=modify /COMPONENTS=base /TASKS=""'
        $expected = @('catalog')
        if ($case -eq 'add-web') {
            $expected += 'pages'
            $options = $options.Replace('=base ', '=base,web ')
        } elseif ($case -eq 'remove-web') {
            $expected = @()
        } elseif ($case -eq 'changed-file') {
            # Damage an inert file without changing its length. Only the
            # authenticated incoming digest should reject the local copy.
            $license = Join-Path "$root\versions\$($installed.active.id)" 'app\LICENSE'
            $bytes = [IO.File]::ReadAllBytes($license)
            $bytes[0] = $bytes[0] -bxor 1
            [IO.File]::WriteAllBytes($license, $bytes)
            $expected += @('runtime','cli')
        } elseif ($case -eq 'repair') {
            $expected += @('runtime','cli')
            $options = '/CURRENTUSER /LANG=en /ACTION=repair'
            [IO.File]::Delete("$root\ivoraige-cli.exe")
        }
        $run.code = Invoke-Guest $manager $options $run ''
        if ($run.code) { throw "Registered maintenance failed at $case" }
        $next = Get-Content -LiteralPath "$root\maintenance\installation.json" -Raw -Encoding UTF8 | ConvertFrom-Json
        $regState = Get-ItemProperty -LiteralPath $reg
        $got = @($run.requests | Where-Object method -eq 'GET' | ForEach-Object asset)
        if (($got -join ',') -cne ($expected -join ',') -or $next.installId -cne $installed.installId -or
            $next.revision -eq $installed.revision -or $next.revision -cne $regState.Revision -or
            $next.active.entries.web -ne ($case -eq 'add-web') -or $next.active.entries.tray -or
            $next.active.entries.desktop -or !(Test-Path -LiteralPath "$root\ivoraige-cli.exe") -or
            (Test-Path -LiteralPath "$root\versions\$($installed.active.id)") -or
            (Test-Path -LiteralPath "$root\maintenance\change.json")) { throw "Unexpected $case result" }
        $expectedFile = $catalog.assets.cli.files | Where-Object path -eq 'app/LICENSE'
        $license = Join-Path "$root\versions\$($next.active.id)" 'app\LICENSE'
        if ((Get-FileHash -LiteralPath $license -Algorithm SHA256).Hash -ne $expectedFile.sha256) {
            throw 'Did not restore the signed license'
        }
        $installed = $next
        $run.passed = $true
    }
}

function Test-Choice([int]$bits, [string]$fault = '') {
    $name = if ($fault) { $fault } else { "selection-$bits" }
    $web = [bool]($bits -band 1)
    $desktop = [bool]($bits -band 2)
    $tray = [bool]($bits -band 4)
    $choices = 'base'
    $expected = @('catalog','runtime','cli')
    if ($web) { $choices += ',web' }
    if ($web -or $desktop) { $expected += 'pages' }
    if ($desktop) { $choices += ',desktop'; $expected += 'desktop' }
    if ($tray) { $choices += ',tray'; $expected += 'tray' }
    $run = [ordered]@{ selection = $choices; requests = @(); passed = $false }
    $report.runs[$name] = $run
    Record-Stage "$name-download"
    $log = Join-Path $env:TEMP "ivoraige-online-$name.log"
    $options = $option + ' /LANG=en /COMPONENTS=' + $choices + ' /TASKS="" /LOG="' + $log + '"'
    $run.code = Invoke-Guest $Setup $options $run $fault
    Record-Stage "$name-verify"
    foreach ($request in $run.requests) {
        if ($request.asset -notin $expected) { throw 'Unselected component requested' }
    }
    if ($Offline) {
        if ($run.requests.Count) { throw 'Offline setup contacted the channel' }
    } elseif ($fault -eq 'missing') {
        if (!@($run.requests | Where-Object { $_.asset -eq 'runtime' -and $_.status -eq 404 }).Count) {
            throw 'Missing component was not requested'
        }
    } else {
        if ($fault -eq 'signature') { $expected = @('catalog') }
        foreach ($id in $expected) {
            $get = @($run.requests | Where-Object { $_.method -eq 'GET' -and $_.asset -eq $id })
            if ($get.Count -ne 1 -or $get[0].bytes -ne $files[$id].Length) { throw "Incorrect download for $id" }
        }
    }
    if ($fault) {
        if (!$run.code) { throw 'Accepted damaged media' }
        Assert-Clean
        $run.passed = $true
        return
    }
    if ($run.code) {
        # Do not grant Microsoft consent, or count any rejected selection as passing.
        Assert-Clean
        $run.needsWebView2 = $desktop -and (Test-Path -LiteralPath $log) -and
            (Select-String -LiteralPath $log -SimpleMatch 'The desktop needs WebView2' -Quiet)
        return
    }
    $state = Get-Content -LiteralPath "$root\maintenance\installation.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $registration = Get-ItemProperty -LiteralPath $reg
    $remove = (Get-ItemProperty -LiteralPath $arp).UninstallString.Trim('"')
    if ($state.scope -ne $scope -or $state.format -ne 2 -or $state.active.version -ne $catalog.version -or
        $state.active.id -notmatch '^\d+\.\d+\.\d+-[0-9a-f]{12}$' -or
        $registration.InstallLocation -ne $root -or $registration.InstallId -ne $state.installId -or
        $state.active.entries.web -ne $web -or $state.active.entries.desktop -ne $desktop -or
        $state.active.entries.tray -ne $tray -or (Test-Path -LiteralPath $data)) { throw 'Incorrect installation' }
    $version = Join-Path "$root\versions" $state.active.id
    foreach ($id in 'runtime','cli','pages','desktop','tray') {
        $selected = $id -in $expected
        foreach ($item in $probes[$id]) {
            $file = [IO.FileInfo]::new((Join-Path $version $item))
            if ($file.Exists -ne $selected -or ($selected -and !$file.Length)) { throw "Incorrect installed $id" }
        }
    }
    if ((Split-Path -Parent $remove) -ne "$root\maintenance" -or
        (Split-Path -Leaf $remove) -notmatch '^unins\d+\.exe$') { throw 'Unexpected uninstaller' }
    if (!$Machine -and !$Offline -and !$bits) { Test-Management $state }
    Record-Stage "$name-uninstall"
    $count = $run.requests.Count
    $run.uninstall = Invoke-Guest $remove '' $run ''
    if ($run.uninstall -or $run.requests.Count -ne $count) { throw 'Unexpected uninstall result' }
    # The temporary uninstaller can still be removing the original
    # executable when its parent exits. Check the directory, then assert
    # the final state with errors enabled.
    for ($i = 0; $i -lt 40 -and [IO.Directory]::Exists("$root\maintenance"); $i++) {
        Start-Sleep -Milliseconds 250
    }
    Assert-Clean
    $run.passed = $true
    $report.installed++
}

try {
    Record-Stage 'preflight'
    Assert-Clean
    $probes = @{
        runtime = @('runtime\node.exe')
        cli = @('app\src\cli.mjs','app\src\mcp.mjs')
        pages = @('app\dist\web\index.html','app\dist\web\app.js','app\dist\web\app.css')
        desktop = @('app\dist\native\ivoraige-desktop.exe','app\dist\native\DESKTOP-NOTICES.txt')
        tray = @('app\dist\tray\ivoraige-tray.exe','app\dist\tray\ivoraige-settings.exe')
    }
    $names = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $names.Add('current.json', 'catalog')
    $files = @{ catalog = Get-Item -LiteralPath (Join-Path $Channel 'current.json') }
    if ($files.catalog.Length -gt 16MB -or ($files.catalog.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a regular test catalog'
    }
    $body = [IO.File]::ReadAllText($files.catalog.FullName)
    $envelope = $body | ConvertFrom-Json
    $catalog = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($envelope.payload)) | ConvertFrom-Json
    if ($catalog.version -notmatch '^\d+\.\d+\.\d+$' -or $catalog.format -ne 2 -or
        $catalog.expires -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { throw 'Invalid or expired test site' }
    foreach ($id in $probes.Keys) {
        $file = 'ivoraige-' + $catalog.version + '-win32-x64-' + $id + '.tgz'
        $names.Add($file, $id)
        $files[$id] = Get-Item -LiteralPath (Join-Path $Channel $file)
        if ($files[$id].Length -ne $catalog.assets.$id.bytes -or $catalog.assets.$id.file -cne $file) {
            throw 'Incomplete test site'
        }
    }
    foreach ($file in $files.Values) {
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected regular inputs' }
    }
    $sig = [Convert]::FromBase64String($envelope.signature)
    $sig[0] = $sig[0] -bxor 1
    $bad = $body.Replace($envelope.signature, [Convert]::ToBase64String($sig))
    $tampered = [Text.Encoding]::UTF8.GetBytes($bad)
    if ($bad -ceq $body -or $tampered.Length -ne $files.catalog.Length) { throw 'Unexpected catalog encoding' }

    $listener.Start()
    if (!$Machine -and !$Offline) {
        Test-Choice 0 'missing'
        Test-Choice 0 'signature'
    }
    foreach ($bits in 0..7) { Test-Choice $bits }
    if ($report.installed -ne 8) { throw 'Not all installation choices succeeded' }
    $report.success = $true
    Record-Stage 'done'
} catch {
    $report.line = $_.InvocationInfo.ScriptLineNumber
    $report.errorType = $_.Exception.GetType().Name
    Record-Stage $report.stage
    throw
} finally {
    $listener.Stop()
}
