# SPDX-License-Identifier: MIT
# Disposable 64-bit Windows Sandbox only. Run once with a full offline setup.
# No WebView2 installation, alternate data directory or real desktop launch.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Results,
      [switch]$MachineDesktop)

$ErrorActionPreference = 'Stop'
if ([Environment]::UserName -ne 'WDAGUtilityAccount' -or ![Environment]::Is64BitProcess -or
    !([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Elevated Windows Sandbox guest required' }
if ($Setup -notmatch '^[A-Za-z]:\\.+\.exe$' -or !(Test-Path -LiteralPath $Setup -PathType Leaf) -or
    $Results -notmatch '^[A-Za-z]:\\' -or $env:IVORAIGE_DATA_DIR) { throw 'Use local guest paths and the default data directory' }
$reportPath = Join-Path $Results 'silent.json'
if (Test-Path -LiteralPath $reportPath) { throw 'Fresh report required' }
[void][IO.Directory]::CreateDirectory($Results)
$report = [ordered]@{ success = $false; stage = 'preflight'; runs = [ordered]@{}; scopes = [ordered]@{} }
$data = Join-Path $env:LOCALAPPDATA 'ivoraige'
$tag = [guid]::NewGuid().ToString('N')
$occupied = Join-Path $env:LOCALAPPDATA "Programs\ivoraige occupied $tag"
$startup = [Environment]::GetFolderPath('Startup')
$shell = New-Object -ComObject WScript.Shell
$silent = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART'

function Record-Stage($name) {
    $report.stage = $name
    [IO.File]::WriteAllText($reportPath, ($report | ConvertTo-Json -Depth 6))
}

function Require-Condition([bool]$ok, [string]$reason) {
    if (!$ok) { $report.problem = $reason; throw $reason }
}

function Get-ScopeInfo($name) {
    $machine = $name -eq 'machine'
    $hive = if ($machine) { 'HKLM:' } else { 'HKCU:' }
    $base = if ($machine) { $env:ProgramFiles } else { Join-Path $env:LOCALAPPDATA 'Programs' }
    $menu = if ($machine) { 'CommonPrograms' } else { 'Programs' }
    $desk = if ($machine) { 'CommonDesktopDirectory' } else { 'DesktopDirectory' }
    return @{
        root = Join-Path $base 'ivoraige'
        install = "$hive\Software\ivoraige\Install"
        arp = "$hive\Software\Microsoft\Windows\CurrentVersion\Uninstall\ivoraige_is1"
        environment = if ($machine) { 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' } else { 'HKCU:\Environment' }
        shortcuts = @((Join-Path ([Environment]::GetFolderPath($menu)) 'ivoraige.lnk'),
                      (Join-Path ([Environment]::GetFolderPath($desk)) 'ivoraige.lnk'))
    }
}

function Read-PathValue($info) {
    $key = Get-Item -LiteralPath $info.environment
    $value = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    return @{
        value = [string]$value
        kind = if ($null -eq $value) { 'absent' } else { [string]$key.GetValueKind('Path') }
    }
}

function Get-LoginLinks {
    Get-ChildItem -LiteralPath $startup -Filter 'ivoraige-*.lnk' -Force
}

function Assert-Unregistered($info) {
    foreach ($path in @($info.install, $info.arp) + $info.shortcuts) {
        Require-Condition (!(Test-Path -LiteralPath $path)) 'Unexpected registration or shortcut'
    }
}

function Assert-Quiet([bool]$settled) {
    # Brief tray processes are allowed for metadata and login link maintenance.
    $apps = Get-Process -Name 'ivoraige-desktop','ivoraige-settings','ivoraige-tray','node' -ErrorAction SilentlyContinue
    foreach ($app in $apps) {
        if ($app.ProcessName -eq 'node' -and $app.Path -notlike '*\ivoraige\versions\*\runtime\node.exe') { continue }
        if ($app.ProcessName -eq 'ivoraige-tray' -and !$settled -and
            ($app.HasExited -or $app.MainWindowHandle -eq [IntPtr]::Zero)) { continue }
        if ($MachineDesktop -and $app.ProcessName -eq 'ivoraige-desktop' -and !$settled -and
            ($app.HasExited -or $app.MainWindowHandle -eq [IntPtr]::Zero)) {
            $probe = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $app.Id)
            if ((!$probe -and $app.HasExited) -or $probe.CommandLine -match ' --check-webview2-machine$') { continue }
        }
        $report.unexpected = @{ name = $app.ProcessName; settled = $settled }
        throw 'Unexpected application process during silent setup'
    }
}

function Invoke-Silent($name, $file, $options, [bool]$reject = $false) {
    Record-Stage $name
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $file
    $start.Arguments = "$silent $options"
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WindowStyle = 'Hidden'
    $start.WorkingDirectory = $env:TEMP
    $process = [Diagnostics.Process]::Start($start)
    while (!$process.WaitForExit(300)) {
        if ($watch.Elapsed.TotalSeconds -gt 240) { throw 'Setup timed out' }
        Assert-Quiet $false
    }
    $report.runs[$name] = @{ code = $process.ExitCode; elapsedMs = $watch.ElapsedMilliseconds }
    Record-Stage $name
    Require-Condition (($process.ExitCode -ne 0) -eq $reject) 'Unexpected setup exit code'
    Start-Sleep -Milliseconds 750
    Assert-Quiet $true
}

function Assert-Link($path, $target, $arguments) {
    Require-Condition (Test-Path -LiteralPath $path -PathType Leaf) 'Missing shortcut'
    $link = $shell.CreateShortcut($path)
    Require-Condition ($link.TargetPath -eq $target -and $link.Arguments -eq $arguments) 'Incorrect shortcut'
}

# Both scopes default to one per-user data directory and login shortcut.
# A second installation must not take it or leave itself stuck in repair.
function Test-LoginConflict($link, $entry) {
    $machine = Get-ScopeInfo 'machine'
    $root = $machine.root
    $arguments = '--login --data-dir "' + $data + '"'
    Invoke-Silent 'login-other-install' $Setup '/LANG=en /ALLUSERS /COMPONENTS=base,tray /TASKS=""'
    $first = (Get-ItemProperty -LiteralPath $machine.install).Revision
    $log = Join-Path $env:TEMP ('login-conflict-' + [guid]::NewGuid().ToString('N') + '.log')
    Invoke-Silent 'login-conflict' $Setup ('/LANG=en /ALLUSERS /ACTION=modify /TASKS=login /LOG="' + $log + '"')
    $reg = Get-ItemProperty -LiteralPath $machine.install
    $active = [IO.File]::ReadAllText("$root\maintenance\installation.json") | ConvertFrom-Json
    $intent = 'LoginChange-' + $active.installId
    $options = Get-ItemProperty -LiteralPath 'HKCU:\Software\ivoraige'
    Require-Condition ($reg.Revision -ne $first -and $reg.Revision -eq $active.revision -and
        !$reg.PendingIntegration -and !(Test-Path "$root\maintenance\change.json") -and !$options.$intent -and
        [IO.File]::ReadAllText($log).Contains('Setup will finish without changing sign-in startup')) 'Conflict blocked installation or went unreported'
    Assert-Link $link $entry $arguments
    $null = & "$root\ivoraige-cli.exe" setup --help
    Require-Condition ($LASTEXITCODE -eq 0) 'Other scope could not launch'
    Invoke-Silent 'login-other-repair' $Setup '/LANG=en /ALLUSERS /ACTION=repair'
    $remove = (Get-ItemProperty -LiteralPath $machine.arp).UninstallString.Trim('"')
    Require-Condition ($remove -eq "$root\maintenance\unins000.exe") 'Wrong second uninstaller'
    Invoke-Silent 'login-other-remove' $remove ''
    Assert-Unregistered $machine
    Assert-Link $link $entry $arguments
    Require-Condition (@(Get-LoginLinks).Count -eq 1) 'Another scope changed login startup'
    $report.loginConflict = $true
}

# Materialize two interruption points from the real files installed in this
# guest. No production fault switch, forced shutdown or login is required.
function Test-InterruptedChange($info, $pathBefore) {
    $root = $info.root
    $worker = "$root\maintenance\ivoraige-maintenance.exe"
    $menu, $desk = $info.shortcuts
    $initial = Get-ItemProperty -LiteralPath $info.install
    $lock = [IO.File]::Open($desk, 'Open', 'Read', 'Read')
    try {
        Invoke-Silent 'locked-shortcut' $Setup '/CURRENTUSER /COMPONENTS=base /TASKS=""' $true
        Require-Condition ((Get-ItemProperty -LiteralPath $info.install).Revision -eq $initial.Revision -and
            (Test-Path $desk) -and (Test-Path $menu) -and @(Get-LoginLinks).Count -eq 1) 'Lost a locked shortcut'
    } finally { $lock.Dispose() }

    foreach ($partlyApplied in $false, $true) {
        $label = if ($partlyApplied) { 'during-integration' } else { 'before-integration' }
        Record-Stage $label
        $old = [IO.File]::ReadAllText("$root\maintenance\installation.json") | ConvertFrom-Json
        $owned = [IO.File]::ReadAllText("$root\maintenance\owned.json") | ConvertFrom-Json
        $prior = Get-ItemProperty -LiteralPath $info.install
        Require-Condition ($old.revision -eq $prior.Revision -and $old.revision -eq $owned.revision -and
            $old.active.entries.tray -and $prior.Shortcuts -eq '11' -and $prior.PathAdded) 'Unexpected prior setup'
        $next = [guid]::NewGuid().ToString()
        $stage = "$root\.ivoraige-$next"
        $previous = "$root\versions\$($old.active.id)"
        $change = @{ id = $old.installId; before = $old.revision; after = $next }
        [void][IO.Directory]::CreateDirectory("$stage\before\maintenance")
        [void][IO.Directory]::CreateDirectory("$stage\before\bin")
        [void][IO.Directory]::CreateDirectory("$stage\maintenance")
        foreach ($path in 'ivoraige.exe', 'ivoraige-cli.exe', 'bin\ivoraige.exe',
                 'maintenance\installation.json', 'maintenance\owned.json', 'maintenance\channel.json') {
            [IO.File]::Copy("$root\$path", "$stage\before\$path")
        }
        $originalVersion = $old.active.version
        if (!$partlyApplied) {
            $old.active.version = '0.1.1'
            Set-ItemProperty -LiteralPath $info.arp -Name DisplayVersion -Value $old.active.version
        }
        $old.revision = $owned.revision = $next
        $old.active.id = $old.active.version + '-' + $next.Replace('-', '').Substring(0, 12)
        $old.active.entries.tray = $false
        $owned.files = @($owned.files | Where-Object { !$_.StartsWith('app/dist/tray/') })
        foreach ($member in $owned.files) {
            $dest = "$root\versions\$($old.active.id)\$member"
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
            [IO.File]::Copy("$previous\$member", $dest)
        }
        [IO.File]::WriteAllText("$root\maintenance\change.json", ($change | ConvertTo-Json -Compress))
        [IO.File]::WriteAllText("$stage\switching", '')
        foreach ($folder in $stage, $root) {
            [IO.File]::WriteAllText("$folder\maintenance\installation.json", ($old | ConvertTo-Json -Depth 5 -Compress))
            [IO.File]::WriteAllText("$folder\maintenance\owned.json", ($owned | ConvertTo-Json -Depth 5 -Compress))
        }
        if ($partlyApplied) {
            $task = Start-Process -FilePath $worker -ArgumentList 'login-plan-remove' -PassThru -Wait
            Require-Condition (!$task.ExitCode) 'Cannot stage original-user login change'
            $plan = "$next|11|00|$($prior.PathAdded)||login"
            Set-ItemProperty -LiteralPath $info.install -Name PendingIntegration -Value $plan
            [IO.File]::Delete($menu)
        }
        if (!$partlyApplied) {
            # Reject a same-version update after recovery, before a repair could mask stale registration.
            Invoke-Silent "$label-inspect" $Setup '/LANG=en /CURRENTUSER /ACTION=update' $true
            $recovered = [IO.File]::ReadAllText("$root\maintenance\installation.json") | ConvertFrom-Json
            Require-Condition ($recovered.revision -eq $prior.Revision -and
                $recovered.active.version -eq $originalVersion -and
                (Get-ItemProperty -LiteralPath $info.arp).DisplayVersion -eq $originalVersion -and
                !(Test-Path "$root\maintenance\change.json")) 'Stale display version after interruption'
        }
        Invoke-Silent "$label-recover" $Setup '/LANG=en /CURRENTUSER /ACTION=repair'
        $applied = Get-ItemProperty -LiteralPath $info.install
        $active = [IO.File]::ReadAllText("$root\maintenance\installation.json") | ConvertFrom-Json
        Require-Condition ($applied.Revision -eq $active.revision -and !$applied.PendingIntegration -and
            !(Test-Path "$root\maintenance\change.json") -and !(Test-Path $stage) -and
            $active.active.entries.tray -ne $partlyApplied) 'Incorrect interruption recovery'
        if (!$partlyApplied) {
            Require-Condition ((Test-Path $desk) -and (Test-Path $menu) -and @(Get-LoginLinks).Count -eq 1 -and
                $applied.Shortcuts -eq '11' -and $applied.PathAdded) 'Lost original options'
        } else {
            Require-Condition (!(Test-Path $desk) -and !(Test-Path $menu) -and @(Get-LoginLinks).Count -eq 0 -and
                $applied.Shortcuts -eq '00' -and !$applied.PathAdded -and
                (Read-PathValue $info).value -ceq $pathBefore.value) 'Incomplete integration replay'
        }
    }
    Invoke-Silent 'add-options' $Setup '/LANG=en /CURRENTUSER /COMPONENTS=base,tray /TASKS=startmenu,desktopicon,addpath,login'
    foreach ($shortcut in $info.shortcuts) { Assert-Link $shortcut "$root\ivoraige.exe" '' }
    Require-Condition (@(Get-LoginLinks).Count -eq 1 -and (Get-ItemProperty -LiteralPath $info.install).Shortcuts -eq '11') 'Cannot add options'
    Invoke-Silent 'remove-tray' $Setup '/LANG=en /CURRENTUSER /COMPONENTS=base /TASKS=""'
    Require-Condition (!(Test-Path $desk) -and !(Test-Path $menu) -and @(Get-LoginLinks).Count -eq 0 -and
        (Read-PathValue $info).value -ceq $pathBefore.value) 'Removing tray lost integration ownership'
    $report.interruptedChanges = $true
}

function Test-Installation($scope, $choices) {
    $info = Get-ScopeInfo $scope
    $root = $info.root
    $user = $scope -eq 'user'
    $before = Read-PathValue $info
    $tasks = 'startmenu,desktopicon,addpath'
    if ($user) { $tasks += ',login' }
    Invoke-Silent "$scope-install" $Setup "/LANG=en $choices /TASKS=$tasks"
    Record-Stage "$scope-registration"
    $receipt = Get-Content -LiteralPath "$root\maintenance\installation.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $reg = Get-ItemProperty -LiteralPath $info.install
    $arp = Get-ItemProperty -LiteralPath $info.arp
    Require-Condition ($receipt.product -eq 'ivoraige' -and $receipt.format -eq 2 -and $receipt.scope -eq $scope -and
        $receipt.installId -match '^[0-9a-f-]{36}$' -and $receipt.installId -eq $reg.InstallId -and
        $reg.InstallLocation -eq $root -and $receipt.active.id -match '^\d+\.\d+\.\d+-[a-f0-9]{12}$') 'Invalid installation record'
    Require-Condition ($arp.DisplayName -like 'ivoraige*' -and $arp.DisplayVersion -eq $receipt.active.version -and
        $arp.InstallLocation.TrimEnd('\') -eq $root) 'Incorrect Windows application registration'
    $manager = Join-Path $root 'maintenance\ivoraige-setup.exe'
    $switch = if ($user) { '/CURRENTUSER' } else { '/ALLUSERS' }
    Require-Condition ($arp.ModifyPath -eq ('"' + $manager + '" ' + $switch) -and
        (Test-Path -LiteralPath $manager -PathType Leaf)) 'Missing scoped management program'
    $uninstaller = $arp.UninstallString.Trim('"')
    Require-Condition ((Split-Path -Parent $uninstaller) -eq "$root\maintenance" -and
        (Split-Path -Leaf $uninstaller) -match '^unins\d+\.exe$') 'Unexpected uninstaller'
    $version = Join-Path "$root\versions" $receipt.active.id
    $entry = "$root\ivoraige.exe"
    $owned = @($entry, "$root\ivoraige-cli.exe", "$root\bin\ivoraige.exe", "$root\maintenance\owned.json",
        "$root\maintenance\installation.json", "$root\maintenance\ivoraige-maintenance.exe",
        $uninstaller, "$version\runtime\node.exe", "$version\app\src\cli.mjs")
    foreach ($file in $owned) {
        Require-Condition ((Get-Item -LiteralPath $file).Length -gt 0) 'Missing installation file'
    }
    $entries = $receipt.active.entries
    $desktop = $MachineDesktop -and !$user
    Require-Condition ($entries.tray -eq $user -and $entries.web -eq (-not $user) -and $entries.desktop -eq $desktop -and
        (Test-Path -LiteralPath "$version\app\dist\tray\ivoraige-tray.exe") -eq $user -and
        (Test-Path -LiteralPath "$version\app\dist\tray\ivoraige-settings.exe") -eq $user -and
        (Test-Path -LiteralPath "$version\app\dist\web\index.html") -eq (-not $user) -and
        (Test-Path -LiteralPath "$version\app\dist\native\ivoraige-desktop.exe") -eq $desktop) 'Incorrect component selection'
    Record-Stage "$scope-integration"
    foreach ($path in $info.shortcuts) { Assert-Link $path $entry '' }
    $after = Read-PathValue $info
    $prefix = $before.value
    if ($prefix -and !$prefix.EndsWith(';')) { $prefix += ';' }
    Require-Condition ($after.value -ceq ($prefix + "$root\bin") -and
        ($before.kind -eq 'absent' -or $before.kind -eq $after.kind)) 'Unexpected PATH change'
    $links = @(Get-LoginLinks)
    Require-Condition ($links.Count -eq [int]$user) 'Unexpected startup link count'
    if ($user) {
        Require-Condition ($links[0].Name -match '^ivoraige-[0-9a-f]{64}\.lnk$') 'Invalid startup link name'
        Assert-Link $links[0].FullName $entry ('--login --data-dir "' + $data + '"')
    }
    Require-Condition (!(Test-Path -LiteralPath $data)) 'Silent setup created user data'
    $report.scopes[$scope] = @{ registration = $true; shortcuts = $true; login = $user; path = $true; entries = $entries }
    if ($user) {
        # Inno builds its tasks list after component selection. A successful
        # repair must not silently restore the defaults over user choices.
        Invoke-Silent 'repair-with-tasks' $Setup '/LANG=en /CURRENTUSER /ACTION=repair'
        $fixed = [IO.File]::ReadAllText("$root\maintenance\installation.json") | ConvertFrom-Json
        Require-Condition ($fixed.installId -eq $receipt.installId -and $fixed.revision -ne $receipt.revision -and
            $fixed.revision -eq (Get-ItemProperty -LiteralPath $info.install).Revision -and
            $fixed.active.entries.tray -and !$fixed.active.entries.web -and !$fixed.active.entries.desktop -and
            (Read-PathValue $info).value -ceq $after.value -and !(Test-Path $version)) 'Repair lost installation choices'
        foreach ($path in $info.shortcuts) { Assert-Link $path $entry '' }
        $links = @(Get-LoginLinks)
        Require-Condition ($links.Count -eq 1) 'Repair changed login startup'
        Assert-Link $links[0].FullName $entry ('--login --data-dir "' + $data + '"')
        $report.scopes[$scope].repair = $true
        Test-LoginConflict $links[0].FullName $entry
        Test-InterruptedChange $info $before
        [void][IO.Directory]::CreateDirectory("$root\unrelated")
        [void][IO.Directory]::CreateDirectory($data)
        [IO.File]::WriteAllText("$root\unrelated\keep.txt", 'not owned')
        [IO.File]::WriteAllText("$data\keep.txt", 'user data')
    }
    Invoke-Silent "$scope-uninstall" $uninstaller ''
    Record-Stage "$scope-removed"
    # The temporary uninstaller can still be removing the original
    # executable when its parent exits. Check the directory, then assert
    # the final state with errors enabled.
    for ($i = 0; $i -lt 40 -and [IO.Directory]::Exists("$root\maintenance"); $i++) {
        Start-Sleep -Milliseconds 250
    }
    Assert-Unregistered $info
    foreach ($file in $owned + @($version)) {
        Require-Condition (!(Test-Path -LiteralPath $file)) 'Managed file or version retained'
    }
    Require-Condition (!(Test-Path -LiteralPath "$root\maintenance")) 'Maintenance directory retained'
    $restored = Read-PathValue $info
    Require-Condition ($restored.kind -eq $before.kind -and $restored.value -ceq $before.value) 'PATH not restored'
    Require-Condition (@(Get-LoginLinks).Count -eq 0) 'Startup link not removed'
    if ($user) {
        Require-Condition ([IO.File]::ReadAllText("$root\unrelated\keep.txt") -ceq 'not owned' -and
            [IO.File]::ReadAllText("$data\keep.txt") -ceq 'user data') 'Unrelated file or user data lost'
        $report.scopes[$scope].preserved = $true
    }
    if (!$user) { Require-Condition (!(Test-Path -LiteralPath $root)) 'New program root retained' }
    $report.scopes[$scope].removed = $true
}

try {
    Record-Stage 'preflight'
    foreach ($scope in 'machine','user') {
        $info = Get-ScopeInfo $scope
        Assert-Unregistered $info
        Require-Condition (!(Test-Path -LiteralPath $info.root)) 'Existing installation directory'
    }
    Require-Condition (!(Test-Path -LiteralPath $data) -and !(Test-Path -LiteralPath $occupied) -and
        @(Get-LoginLinks).Count -eq 0) 'Clean guest required'
    Assert-Quiet $true
    [void][IO.Directory]::CreateDirectory($occupied)
    [IO.File]::WriteAllText("$occupied\keep.txt", 'existing')
    Invoke-Silent 'occupied' $Setup ('/LANG=en /CURRENTUSER /COMPONENTS=base /DIR="' + $occupied + '"') $true
    Assert-Unregistered (Get-ScopeInfo 'user')
    Require-Condition (@(Get-ChildItem -LiteralPath $occupied -Force).Count -eq 1 -and
        [IO.File]::ReadAllText("$occupied\keep.txt") -ceq 'existing') 'Nonempty directory changed'
    # A safe-looking directory can grant Modify on only its children.
    # Create a new empty fixture inside the guest. Never change an existing ACL.
    $unsafeRoot = Join-Path $env:ProgramFiles "ivoraige inherited permissions $tag"
    if (Test-Path -LiteralPath $unsafeRoot) { throw 'Fresh permissions fixture required' }
    $access = [Security.AccessControl.DirectorySecurity]::new()
    foreach ($sid in 'S-1-5-32-544','S-1-5-18') {
        $access.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.SecurityIdentifier]::new($sid),
            [Security.AccessControl.FileSystemRights]::FullControl,
            [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit',
            [Security.AccessControl.PropagationFlags]::None,
            [Security.AccessControl.AccessControlType]::Allow))
    }
    $users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
    $access.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $users,
        [Security.AccessControl.FileSystemRights]::Modify,
        [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit',
        [Security.AccessControl.PropagationFlags]::InheritOnly,
        [Security.AccessControl.AccessControlType]::Allow))
    [void][IO.Directory]::CreateDirectory($unsafeRoot, $access)
    Require-Condition (@(Get-ChildItem -LiteralPath $unsafeRoot -Force).Count -eq 0) 'Empty fixture required'
    $acl = (Get-Acl -LiteralPath $unsafeRoot).Sddl
    Invoke-Silent 'inherited-write' $Setup ('/LANG=en /ALLUSERS /COMPONENTS=base /DIR="' + $unsafeRoot + '"') $true
    Assert-Unregistered (Get-ScopeInfo 'machine')
    Require-Condition (@(Get-ChildItem -LiteralPath $unsafeRoot -Force).Count -eq 0 -and
        (Get-Acl -LiteralPath $unsafeRoot).Sddl -ceq $acl) 'Untrusted destination changed'
    # Only the physical parent grants Users the right to replace a child.
    # A SUBST drive hides that parent from the installer's lexical walk.
    $parent = Join-Path $env:ProgramFiles "ivoraige mapped parent $tag"
    if (Test-Path -LiteralPath $parent) { throw 'Fresh mapping fixture required' }
    $access.PurgeAccessRules($users)
    $access.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $users,
        [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles,
        [Security.AccessControl.AccessControlType]::Allow))
    [void][IO.Directory]::CreateDirectory($parent, $access)
    $mapped = [IO.Directory]::CreateDirectory("$parent\mapped").FullName
    subst.exe Q: $mapped
    Require-Condition ($LASTEXITCODE -eq 0) 'Could not create guest drive mapping'
    try {
        Invoke-Silent 'mapped-root' $Setup '/LANG=en /ALLUSERS /COMPONENTS=base /DIR="Q:\ivoraige"' $true
        Assert-Unregistered (Get-ScopeInfo 'machine')
        Require-Condition (@(Get-ChildItem -LiteralPath $mapped -Force).Count -eq 0) 'Mapped destination changed'
    } finally {
        subst.exe Q: /D
    }
    $argsMachine = '/ALLUSERS /COMPONENTS=base,web'
    if ($MachineDesktop) { $argsMachine += ',desktop' }
    Test-Installation 'machine' $argsMachine
    Test-Installation 'user' '/CURRENTUSER /COMPONENTS=base,tray'
    Assert-Quiet $true
    $report.success = $true
    Record-Stage 'done'
} catch {
    $report.line = $_.InvocationInfo.ScriptLineNumber
    $report.errorType = $_.Exception.GetType().Name
    Record-Stage $report.stage
    throw
}
