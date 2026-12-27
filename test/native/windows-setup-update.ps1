# SPDX-License-Identifier: MIT
# Run once in a disconnected Windows Sandbox with two builds signed by the
# same test key. Only public inputs are read from the guest's mapped kit.
param([Parameter(Mandatory)][string]$Kit, [Parameter(Mandatory)][string]$Output, [switch]$Automatic, [switch]$AddTray)

$ErrorActionPreference = 'Stop'
if ([Environment]::UserName -ne 'WDAGUtilityAccount' -or ![Environment]::Is64BitProcess -or
    @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.NetworkInterfaceType -ne 'Loopback' -and $_.OperationalStatus -eq 'Up'
    }).Count) { throw 'A disconnected 64-bit Windows Sandbox guest is required' }
if ($Kit -notmatch '^[A-Z]:\\' -or $Output -notmatch '^[A-Z]:\\' -or $env:IVORAIGE_DATA_DIR) {
    throw 'Use local guest paths and the default data directory'
}
if ($Automatic -and $AddTray) { throw 'Use a fresh sandbox for each update scenario' }
$traySelected = [bool]$Automatic
$result = Join-Path $Output 'update.json'
if (Test-Path -LiteralPath $result) { throw 'Fresh results required' }
[void][IO.Directory]::CreateDirectory($Output)
$root = Join-Path $env:LOCALAPPDATA 'Programs\ivoraige'
$maintenance = "$root\maintenance"
$manager = "$maintenance\ivoraige-setup.exe"
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'ivoraige.lnk'
$reg = 'HKCU:\Software\ivoraige\Install'
$arp = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ivoraige_is1'
$cache = Join-Path $env:LOCALAPPDATA 'ivoraige-updates'
$report = [ordered]@{ success = $false; stage = 'preflight'; runs = [ordered]@{}; versions = @() }
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 19876)
$online = 'ivoraige-0.1.1-windows-x64-online.exe'
$names = @{ 'update.json' = 'offer'; 'current.json' = 'catalog' }
$names[$online] = 'installer'
$missing = @{}
foreach ($id in 'runtime','cli','pages','desktop','tray') {
    $names["ivoraige-0.1.1-win32-x64-$id.tgz"] = $id
    $missing["ivoraige-0.1.0-win32-x64-$id.tgz"] = $id
}
$files = @{}

function Write-UpdateStage($name) {
    $report.stage = $name
    [IO.File]::WriteAllText($result, ($report | ConvertTo-Json -Depth 7))
}

function Read-Json($path) {
    return ([IO.File]::ReadAllText($path) | ConvertFrom-Json)
}

# Use a fixed allowlist. Request text never becomes a filesystem path.
function Send-Response($client, $run, $fault) {
    try {
        $client.ReceiveTimeout = 5000
        $client.SendTimeout = 15000
        $stream = $client.GetStream()
        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::ASCII)
        $line = $reader.ReadLine()
        if (!$line) { return }
        if (!($line -cmatch '^(GET|HEAD) /([A-Za-z0-9._-]+) HTTP/1\.[01]$')) {
            throw 'Unexpected HTTP request'
        }
        $method = $Matches[1]
        $file = $Matches[2]
        for ($i = 0; $reader.ReadLine(); $i++) {
            if ($i -ge 64) { throw 'Too many HTTP request headers' }
        }
        if ($missing.ContainsKey($file)) {
            $run.requests += "404-$method-0.1.0-$($missing[$file])"
            $response = "HTTP/1.1 404 Not Found`r`nConnection: close`r`nContent-Length: 0`r`n`r`n"
            $bytes = [Text.Encoding]::ASCII.GetBytes($response)
            $stream.Write($bytes, 0, $bytes.Length)
            return
        }
        $id = $names[$file]
        if (!$id) { throw 'Unexpected channel file' }
        if ($method -eq 'HEAD' -and ($fault -ne 'add-tray' -or $id -ne 'tray')) { throw 'Unexpected HEAD request' }
        $item = $files[$id]
        if ($fault -eq 'expired') { $item = $files["expired-$id"] }
        if (!$item) { throw 'Requested a component after an expired document' }
        $header = "HTTP/1.1 200 OK`r`nConnection: close`r`nCache-Control: no-store`r`nContent-Length: $($item.Length)`r`nContent-Type: application/octet-stream`r`n`r`n"
        $bytes = [Text.Encoding]::ASCII.GetBytes($header)
        $stream.Write($bytes, 0, $bytes.Length)
        if ($method -eq 'HEAD') { return }
        $source = $item.OpenRead()
        try {
            if ($fault -eq 'damaged' -and $id -eq 'installer') {
                $stream.WriteByte($source.ReadByte() -bxor 1)
            }
            $source.CopyTo($stream)
        } finally { $source.Dispose() }
        $run.requests += $id
    } finally { $client.Close() }
}

function Invoke-Guest($name, $file, $options, $fault = '') {
    $run = [ordered]@{ requests = @(); code = $null }
    $report.runs[$name] = $run
    Write-UpdateStage $name
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $file
    $start.Arguments = $options
    $start.UseShellExecute = $false
    $start.WorkingDirectory = $env:TEMP
    $start.CreateNoWindow = $true
    $start.WindowStyle = 'Hidden'
    $console = $file -eq "$root\ivoraige-cli.exe"
    $start.RedirectStandardOutput = $console
    $start.RedirectStandardError = $console
    $process = [Diagnostics.Process]::Start($start)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        if ($console) {
            $stdout = $process.StandardOutput.ReadToEndAsync()
            $stderr = $process.StandardError.ReadToEndAsync()
        }
        while (!$process.WaitForExit(25)) {
            if ($timer.Elapsed.TotalSeconds -gt 240) { throw 'Guest operation timed out' }
            if ($serving -and $listener.Pending()) { Send-Response $listener.AcceptTcpClient() $run $fault }
        }
        $run.code = $process.ExitCode
        if (!$console) { return }
        if (!$stdout.Wait(5000) -or !$stderr.Wait(5000)) { throw 'Console streams stayed open' }
        return $stdout.Result
    } finally { $process.Dispose() }
}

function Invoke-Setup($name, $file, $options, [string]$Reject = '') {
    $log = Join-Path $env:TEMP "ivoraige-update-$name.log"
    $flags = '/CURRENTUSER /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LANG=en /LOG="' + $log + '" '
    $null = Invoke-Guest $name $file ($flags + $options)
    $code = $report.runs[$name].code
    if ($Reject) {
        if (!$code -or !(Select-String -LiteralPath $log -SimpleMatch $Reject -Quiet)) {
            throw 'Setup did not explicitly reject the requested action'
        }
        $report.runs[$name].rejected = $true
    } elseif ($code) { throw 'Setup failed' }
}

function Invoke-Update($name, $action, $expected = '', $fault = '') {
    $text = Invoke-Guest $name "$root\ivoraige-cli.exe" "update $action --json" $fault
    $run = $report.runs[$name]
    if (!$text) { throw 'No CLI response' }
    $info = $text | ConvertFrom-Json
    $run.phase = $info.phase
    $run.current = $info.current
    $run.error = $info.error -eq $true
    if (($run.requests -join ',') -cne $expected -or $info.available -ne $true -or $info.busy -or
        $info.scope -ne 'user' -or $info.canSchedule -ne $true -or $info.canNotify -ne $traySelected -or
        $info.error -ne [bool]$fault -or $run.code -ne [int][bool]$fault) { throw 'Unexpected CLI update result' }
    return $info
}

function Check-Install($name, $version, $tools, $prior) {
    Write-UpdateStage $name
    $state = Read-Json "$maintenance\installation.json"
    $config = Read-Json "$maintenance\channel.json"
    $owned = Read-Json "$maintenance\owned.json"
    $registration = Get-ItemProperty -LiteralPath $reg
    $program = Get-ItemProperty -LiteralPath $arp
    $entry = $state.active.entries
    if ($state.format -ne 2 -or $state.scope -ne 'user' -or $state.active.version -cne $version -or
        $state.active.id -cnotmatch ('^' + [regex]::Escape($version) + '-[0-9a-f]{12}$') -or
        $state.installId -cnotmatch '^[a-f0-9-]{36}$' -or $state.revision -cnotmatch '^[a-f0-9-]{36}$' -or
        $registration.InstallLocation -ne $root -or $registration.InstallId -cne $state.installId -or
        $registration.Revision -cne $state.revision -or $owned.revision -cne $state.revision -or
        $program.DisplayVersion -cne $version -or $program.ModifyPath -ne ('"' + $manager + '" /CURRENTUSER') -or
        $config.channel.manifest -cne 'http://127.0.0.1:19876/current.json' -or $config.version -cne $version -or
        $entry.web -ne (!$Automatic) -or $entry.desktop -ne [bool]$Automatic -or $entry.tray -ne $traySelected -or
        (Test-Path -LiteralPath "$maintenance\change.json") -or $registration.PendingIntegration) {
        throw 'Installation identity, entries or Windows integration diverged'
    }
    if ($prior -and ($state.installId -cne $prior.installId -or $state.revision -ceq $prior.revision)) {
        throw 'Expected a new revision in the same installation'
    }
    $slot = "$root\versions\$($state.active.id)"
    if ((Read-Json "$slot\app\package.json").version -cne $version) { throw 'Wrong application package version' }
    foreach ($item in 'runtime\node.exe','app\src\cli.mjs','app\dist\web\index.html','app\dist\web\app.js','app\dist\web\app.css') {
        if (!(Get-Item -LiteralPath "$slot\$item").Length) { throw 'Missing selected component' }
    }
    if ((Test-Path -LiteralPath "$slot\app\dist\native\ivoraige-desktop.exe") -ne [bool]$Automatic) {
        throw 'Wrong desktop selection'
    }
    foreach ($item in 'app\dist\tray\ivoraige-tray.exe','app\dist\tray\ivoraige-settings.exe') {
        if ((Test-Path -LiteralPath "$slot\$item" -PathType Leaf) -ne $traySelected -or
            ($traySelected -and !(Get-Item -LiteralPath "$slot\$item").Length)) { throw 'Wrong tray selection' }
    }
    foreach ($item in 'ivoraige.exe','ivoraige-cli.exe','bin\ivoraige.exe','maintenance\ivoraige-maintenance.exe') {
        if ([Diagnostics.FileVersionInfo]::GetVersionInfo("$root\$item").ProductVersion -cne $tools) {
            throw 'Unexpected launcher or maintenance executable version'
        }
    }
    $managerHash = (Get-FileHash -LiteralPath $manager -Algorithm SHA256).Hash
    $report.versions += @{ stage = $name; application = $version; launchers = $tools; manager = $managerHash
        display = $program.DisplayVersion; entries = $entry; retained = $owned.previous.active.version }
    return $state
}

function Check-Preferences($name, $version) {
    $info = Invoke-Update $name 'status'
    if ($info.current -cne $version -or $info.phase -ne 'idle' -or $info.download -ne $false -or
        $info.nextStart -ne $true -or $info.remind -ne $false) { throw 'Personal update settings did not persist' }
}

function Test-ManagerRejection($name, $action, $tools, $prior) {
    $before = $report.versions[-1].manager
    Invoke-Setup $name $manager "/ACTION=$action" -Reject 'Use the offline installer for ivoraige 0.1.0'
    $requests = $report.runs[$name].requests
    if ($tools -eq '0.1.0') {
        if (!$requests.Count -or @($requests | Where-Object {
            $_ -ne 'catalog' -and $_ -notmatch '^404-(GET|HEAD)-0\.1\.0-(runtime|cli|pages)$'
        }).Count) { throw 'Expected only the current catalog or unavailable original archives' }
    } elseif ($requests.Count) { throw 'Mismatched manager contacted the update channel' }
    $state = Check-Install "$name-state" '0.1.0' $tools $null
    if ($state.revision -cne $prior.revision -or $state.installId -cne $prior.installId -or
        $state.active.id -cne $prior.active.id -or $report.versions[-1].manager -ne $before -or
        (Get-ItemProperty -LiteralPath $reg).Shortcuts -ne '00' -or (Test-Path -LiteralPath $menu)) {
        throw 'Rejected maintenance changed the installation'
    }
}

function Get-Candidate($status) {
    $folders = @(Get-ChildItem -LiteralPath $queue -Directory -Filter 'candidate-*')
    if ($status.phase -ne 'ready' -or $folders.Count -ne 1 -or
        ($folders[0].Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected one verified candidate' }
    return $folders[0].FullName
}

function Test-Redownload($status) {
    Write-UpdateStage 'damage-cached-pages'
    $old = Get-Candidate $status
    $page = Join-Path $old $files.pages.Name
    $digest = (Get-FileHash -LiteralPath $files.pages.FullName -Algorithm SHA256).Hash
    $item = Get-Item -LiteralPath $page
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-FileHash -LiteralPath $page -Algorithm SHA256).Hash -ne $digest) { throw 'Invalid initial pages archive' }
    $stream = [IO.File]::Open($page, 'Open', 'ReadWrite', 'None')
    try {
        $first = $stream.ReadByte()
        $stream.Position = 0
        $stream.WriteByte($first -bxor 1)
    } finally { $stream.Dispose() }
    if ((Get-Item -LiteralPath $page).Length -ne $files.pages.Length -or
        (Get-FileHash -LiteralPath $page -Algorithm SHA256).Hash -eq $digest) { throw 'Failed to damage cached pages' }
    $log = Join-Path $env:TEMP 'ivoraige-update-pages.log'
    $revision = (Read-Json "$maintenance\installation.json").revision
    $argsForSetup = '/CURRENTUSER /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LANG=en /LOG="' + $log +
        '" /ACTION=update /IVORAIGECACHE /EXPECTED=' + $revision
    $null = Invoke-Guest 'damaged-pages' (Join-Path $old $online) $argsForSetup
    $run = $report.runs['damaged-pages']
    if ($run.code -ne 7 -or $run.requests.Count -or
        !(Select-String -LiteralPath $log -SimpleMatch 'The downloaded files are missing or invalid' -Quiet) -or
        (Read-Json "$maintenance\installation.json").revision -ne $revision) {
        throw 'Setup did not reject damaged cached pages while keeping the installed copy'
    }
    $again = Invoke-Update 'redownload' 'download' 'catalog,installer,runtime,cli,pages'
    $next = Get-Candidate $again
    $replacement = Join-Path $next $files.pages.Name
    if ($next -eq $old -or (Test-Path -LiteralPath $old) -or
        (Get-FileHash -LiteralPath $replacement -Algorithm SHA256).Hash -ne $digest) {
        throw 'Manual download did not replace the damaged candidate'
    }
    $report.pagesReplaced = $true
    return $again
}

function Invoke-AddTray($Setup, $revision) {
    # Keep the UI helpers and their setup-specific variables in this scope.
    $Language = 'en'
    . (Join-Path $PSScriptRoot 'windows-setup-ui.ps1')
    Initialize-WizardControls
    $run = [ordered]@{ requests = @(); code = $null }
    $report.runs.addTray = $run
    Write-UpdateStage 'cache-wizard'
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Setup
    $start.WorkingDirectory = Split-Path -Parent $Setup
    $start.Arguments = "/CURRENTUSER /LANG=en /ACTION=update /IVORAIGECACHE /EXPECTED=$revision"
    $start.UseShellExecute = $false
    $started = Get-Date
    $loader = [Diagnostics.Process]::Start($start)
    try {
        $wizard = Wait-For 45 { Get-SetupWindow 'TWizardForm' }
        if (!$wizard) { throw 'No cached update wizard' }
        $handle = [IntPtr]$wizard.Current.NativeWindowHandle
        $change = 'Update to 0.1.1 and change options'
        $list = Wait-List $change
        Assert-Option 'Update to 0.1.1 and keep installed options' 1
        Assert-Option $change 0 -toggle
        Press 'Next'

        Write-UpdateStage 'cache-options'
        $list = Wait-List $labels.web
        Assert-Option $labels.web 1
        Assert-Option $labels.desktop 0
        Assert-Option $labels.tray 0 -toggle
        Press 'Next'
        $list = Wait-List $labels.start
        Assert-Option $labels.login 0
        Press 'Next'

        Write-UpdateStage 'cache-review'
        $memo = Wait-For 10 { Read-Visible 'TNewMemo' }
        if (!$memo -or !$memo.Contains($labels.web) -or !$memo.Contains($labels.tray) -or
            $memo.Contains($labels.desktop) -or $memo -notmatch $labels.sizes) { throw 'Wrong update summary' }
        $run.downloadMiB = [double]::Parse($Matches[1].Replace(',', '.'), [Globalization.CultureInfo]::InvariantCulture)
        $run.trayBytes = $files.tray.Length
        if ($run.downloadMiB -le 0 -or [Math]::Abs($run.downloadMiB - $run.trayBytes / 1MB) -gt 0.051) {
            throw 'Expected the tray download size only'
        }
        Write-UpdateStage 'cache-install'
        Press 'Install'
        # Pump the loopback server while Inno waits for the additional archive.
        $list = Wait-For 180 {
            if ($listener.Pending()) { Send-Response $listener.AcceptTcpClient() $run 'add-tray' }
            if ($loader.HasExited) { throw 'Cached wizard exited before Finish' }
            $box = [WizardControls]::VisibleChild($handle, 'TNewCheckListBox')
            if ($box -ne [IntPtr]::Zero -and [WizardControls]::State($box, $labels.open, $false) -ge 0) { return $box }
        }
        if (!$list -or ($run.requests -join ',') -cne 'tray') { throw 'Expected one additional tray download' }
        Write-UpdateStage 'cache-finish'
        Assert-Option $labels.open 1 -toggle
        Press 'Finish'
        if (!$loader.WaitForExit(15000)) { throw 'Cached installer did not exit' }
        $run.code = $loader.ExitCode
        if ($run.code -ne 0 -or (Get-InstalledProcesses)) { throw 'Unexpected installation or launch' }
    } finally { $loader.Dispose() }
}

function Wait-ForUpgrade($path) {
    Write-UpdateStage 'observe-handoff'
    $timer = [Diagnostics.Stopwatch]::StartNew()
    # The EXE loader may have exited before the caller can observe it. The
    # authoritative completion is a new registered revision and no journal.
    while ($timer.Elapsed.TotalSeconds -lt 150) {
        Start-Sleep -Milliseconds 250
        $current = Get-ItemProperty -LiteralPath $reg -ErrorAction SilentlyContinue
        if (!$current.Revision -or $current.Revision -ceq $initial.revision -or $current.PendingIntegration -or
            (Test-Path -LiteralPath "$maintenance\change.json")) { continue }
        if (Get-Process -Name 'ivoraige-*' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $path }) { continue }
        $report.handoffCommitted = $true
        return
    }
    throw 'Did not observe a registered upgrade'
}

try {
    Write-UpdateStage 'preflight'
    foreach ($path in $reg, $arp, $reg.Replace('HKCU:','HKLM:'), $arp.Replace('HKCU:','HKLM:'),
             $root, $cache, "$env:LOCALAPPDATA\ivoraige") {
        if (Test-Path -LiteralPath $path) { throw 'A fresh sandbox is required' }
    }
    foreach ($file in $names.Keys) { $files[$names[$file]] = Get-Item -LiteralPath "$Kit\site\$file" }
    $files['expired-offer'] = Get-Item -LiteralPath "$Kit\expired\update.json"
    $files['expired-catalog'] = Get-Item -LiteralPath "$Kit\expired\current.json"
    foreach ($item in $files.Values) {
        if (!$item.Length -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Expected regular channel assets'
        }
    }
    $signed = Read-Json $files.offer.FullName
    $offer = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($signed.payload)) | ConvertFrom-Json
    if ($offer.version -ne '0.1.1' -or $offer.installer.file -cne $online -or
        $offer.installer.bytes -ne $files.installer.Length -or !$offer.entries.web -or
        !$offer.entries.desktop -or !$offer.entries.tray) { throw 'Expected full 0.1.1 channel' }

    $choices = if ($Automatic) { '/COMPONENTS=base,desktop,tray /TASKS=startmenu' }
        elseif ($AddTray) { '/COMPONENTS=base,web /TASKS=""' }
        else { '/COMPONENTS=base,web,tray /TASKS=""' }
    Invoke-Setup 'first-offline' "$Kit\before.exe" $choices
    if (!$Automatic -and !$AddTray) {
        if (!(Read-Json "$maintenance\installation.json").active.entries.tray) { throw 'Missing initial tray' }
        Invoke-Setup 'remove-tray' "$Kit\before.exe" '/ACTION=modify /COMPONENTS=base,web /TASKS=""'
    }
    $initial = Check-Install 'first-state' '0.1.0' '0.1.0' $null
    $queue = Join-Path $cache $initial.installId
    if (!(Invoke-Update 'enable-download' 'download-on').download) { throw 'Download preference missing' }
    if ((Invoke-Update 'disable-download' 'download-off').download) { throw 'Download preference not cleared' }
    $null = Invoke-Update 'enable-next-start' 'nextStart-on'
    $null = Invoke-Update 'disable-reminder' 'remind-off'
    Check-Preferences 'preferences' '0.1.0'

    $listener.Start()
    $serving = $true
    if ($Automatic) {
        $null = Invoke-Update 'download-automatically' 'download-on'
        $ready = Invoke-Update 'download' 'check' 'offer,catalog,installer,runtime,cli,pages,desktop,tray'
    } elseif ($AddTray) {
        $available = Invoke-Update 'check' 'check' 'offer'
        if ($available.version -cne '0.1.1' -or $available.phase -ne 'available') { throw 'No available update' }
        $ready = Invoke-Update 'download' 'download' 'catalog,installer,runtime,cli,pages'
    } else {
        # The site only carries 0.1.1. Editing shortcuts on 0.1.0 needs no payload.
        if (Test-Path -LiteralPath $menu) { throw 'Unexpected initial shortcut' }
        Invoke-Setup 'add-start' $manager '/ACTION=modify /TASKS=startmenu'
        $initial = Check-Install 'added-start-state' '0.1.0' '0.1.0' $initial
        if ($report.runs['add-start'].requests.Count -or (Get-ItemProperty -LiteralPath $reg).Shortcuts -ne '10' -or
            !(Test-Path -LiteralPath $menu -PathType Leaf)) { throw 'Failed to add the Start shortcut locally' }
        $link = (New-Object -ComObject WScript.Shell).CreateShortcut($menu)
        if ($link.TargetPath -ne "$root\ivoraige.exe" -or $link.Arguments) { throw 'Wrong Start shortcut' }
        Invoke-Setup 'remove-start' $manager '/ACTION=modify /TASKS=""'
        $initial = Check-Install 'removed-start-state' '0.1.0' '0.1.0' $initial
        if ($report.runs['remove-start'].requests.Count -or (Get-ItemProperty -LiteralPath $reg).Shortcuts -ne '00' -or
            (Test-Path -LiteralPath $menu)) { throw 'Failed to remove the Start shortcut locally' }
        Test-ManagerRejection 'unavailable-repair' 'repair' '0.1.0' $initial

        $bad = Invoke-Update 'expired-offer' 'check' 'offer' 'expired'
        if ($bad.phase -ne 'idle') { throw 'An expired offer was accepted' }
        $available = Invoke-Update 'check' 'check' 'offer'
        if ($available.phase -ne 'available' -or $available.version -cne '0.1.1' -or $available.held) {
            throw 'Expected an available upgrade'
        }
        $bad = Invoke-Update 'expired-catalog' 'download' 'catalog' 'expired'
        if ($bad.phase -ne 'available') { throw 'An expired catalog was accepted' }
        $bad = Invoke-Update 'damaged-exe' 'download' 'catalog,installer' 'damaged'
        if ($bad.phase -ne 'available' -or @(Get-ChildItem -LiteralPath $queue -Directory -Filter 'candidate-*').Count) {
            throw 'Bad installer left a cached candidate'
        }
        $ready = Invoke-Update 'download' 'download' 'catalog,installer,runtime,cli,pages'
        $ready = Test-Redownload $ready
    }
    $download = Join-Path (Get-Candidate $ready) $online
    $report.installerSha256 = (Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash
    if ($report.installerSha256 -ne $offer.installer.sha256) { throw 'Cached EXE digest mismatch' }

    # Only a newly selected component should need the loopback server.
    if ($AddTray) {
        Invoke-AddTray $download $initial.revision
        $traySelected = $true
    }
    $serving = $false
    $listener.Stop()
    if ($Automatic) {
        . (Join-Path $PSScriptRoot 'windows-workbench.ps1')
        if (!(Test-Path -LiteralPath $menu)) { throw 'Missing Start menu shortcut' }
        Start-Process -FilePath $menu
    } elseif (!$AddTray) {
        $started = Invoke-Update 'handoff' 'install --silent'
        if (!$started.handedOff) { throw 'CLI did not hand the update to setup' }
    }
    Wait-ForUpgrade $download
    $upgraded = Check-Install 'online-state' '0.1.1' '0.1.1' $initial
    if ($report.versions[-2].manager -eq $report.versions[-1].manager) { throw 'Old maintenance EXE retained' }
    if ($Automatic) {
        Write-UpdateStage 'window'
        $desktop = "$root\versions\$($upgraded.active.id)\app\dist\native\ivoraige-desktop.exe"
        $view = Wait-For 35 { Get-DesktopWindow }
        if (!$view -or !(Test-Page $view)) { throw 'New workbench did not open after upgrade' }
        $tray = "$root\versions\$($upgraded.active.id)\app\dist\tray\ivoraige-tray.exe"
        if (!(Wait-For 10 { Get-Process -Name ivoraige-tray -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq $tray } })) { throw 'Upgraded tray did not start' }
        $report.tray = $true
        $status = Invoke-Update 'settings-after-boot' 'status'
        if ($status.current -cne '0.1.1' -or !$status.download -or !$status.nextStart -or $status.remind) {
            throw 'Automatic preferences changed'
        }
        $report.success = $true
        Write-UpdateStage 'done'
        return
    }
    Check-Preferences 'online-preferences' '0.1.1'
    if (@(Get-ChildItem -LiteralPath $queue -Directory -Filter 'candidate-*').Count) {
        throw 'Previous download not reclaimed'
    }
    if ($AddTray) {
        $report.success = $true
        Write-UpdateStage 'done'
        return
    }
    $prior = (Read-Json "$maintenance\owned.json").previous.active
    if ($prior.id -cne $initial.active.id) { throw 'Unexpected retained version' }

    # Only alter an inert member of the validated previous slot, never an
    # executable or user file. Restore exactly the original bytes in finally.
    $license = "$root\versions\$($prior.id)\app\LICENSE"
    $original = [IO.File]::ReadAllBytes($license)
    $changed = $original.Clone()
    $changed[0] = $changed[0] -bxor 1
    try {
        [IO.File]::WriteAllBytes($license, $changed)
        Invoke-Setup 'damaged-rollback' $manager '/ACTION=rollback' -Reject 'The previous program is incomplete'
        $intact = Check-Install 'rejection-state' '0.1.1' '0.1.1' $null
        if ($intact.revision -cne $upgraded.revision -or $intact.installId -cne $initial.installId) {
            throw 'Rejected rollback changed the installation'
        }
    } finally {
        [IO.File]::WriteAllBytes($license, $original)
    }
    Invoke-Setup 'rollback' $manager '/ACTION=rollback'
    # The program goes back. Keep the maintenance and launcher fixes.
    $restored = Check-Install 'restored-state' '0.1.0' '0.1.1' $upgraded
    Check-Preferences 'restored-preferences' '0.1.0'
    if ((Read-Json "$maintenance\channel.json").holdVersion -cne '0.1.1') { throw 'Missing rollback hold' }

    # A newer retained manager must not turn explicit old-version maintenance
    # into an upgrade, even when the matching newer site is reachable.
    $listener.Start()
    $serving = $true
    Test-ManagerRejection 'restored-modify' 'modify' '0.1.1' $restored
    Test-ManagerRejection 'restored-repair' 'repair' '0.1.1' $restored
    $serving = $false
    $listener.Stop()
    if ((Read-Json "$maintenance\channel.json").holdVersion -cne '0.1.1') { throw 'Lost rollback hold' }
    Invoke-Setup 'original-repair' "$Kit\before.exe" '/ACTION=repair'
    $restored = Check-Install 'original-repair-state' '0.1.0' '0.1.0' $restored
    if ($report.versions[-1].manager -ne $report.versions[0].manager) { throw 'Original manager not restored' }
    Check-Preferences 'repair-preferences' '0.1.0'

    Invoke-Setup 'second-offline' "$Kit\after.exe" '/ACTION=update'
    $final = Check-Install 'offline-state' '0.1.1' '0.1.1' $restored
    Check-Preferences 'offline-preferences' '0.1.1'
    if ((Read-Json "$maintenance\channel.json").holdVersion -or
        (Read-Json "$maintenance\owned.json").previous.active.id -cne $restored.active.id) {
        throw 'Offline upgrade did not replace the rollback record'
    }
    # Removing the product retires both versions and this queue. A file
    # outside the download list stays untouched.
    $marker = Join-Path $queue 'unrelated.txt'
    [IO.File]::WriteAllText($marker, 'keep')
    $remove = (Get-ItemProperty -LiteralPath $arp).UninstallString.Trim('"')
    if ($remove -ne "$maintenance\unins000.exe") { throw 'Wrong uninstaller' }
    $null = Invoke-Guest 'uninstall' $remove '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART'
    # The temporary uninstaller removes the original loader after its
    # process exits. Assert the final result with errors enabled.
    for ($i = 0; $i -lt 40 -and [IO.Directory]::Exists($root); $i++) {
        Start-Sleep -Milliseconds 250
    }
    if ($report.runs.uninstall.code -or (Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $arp) -or
        (Test-Path -LiteralPath $reg) -or [IO.File]::ReadAllText($marker) -cne 'keep' -or
        @(Get-ChildItem -LiteralPath $queue -Force).Count -ne 1) { throw 'Uninstall cleanup failed' }
    $report.success = $true
    Write-UpdateStage 'done'
} catch {
    $report.line = $_.InvocationInfo.ScriptLineNumber
    $report.errorType = $_.Exception.GetType().Name
    if ($_.FullyQualifiedErrorId -eq $_.Exception.Message -and $_.Exception.Message -match '^[a-zA-Z0-9 .-]+$') {
        $report.reason = $_.Exception.Message
    }
    Write-UpdateStage $report.stage
    throw
} finally {
    $listener.Stop()
}
