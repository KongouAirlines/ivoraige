# SPDX-License-Identifier: MIT
# Companion to windows-setup-maintenance.ps1. Only the isolated Sandbox
# System session is used. Never read a project or execute an installed plugin.
$ErrorActionPreference = 'Stop'
if (![Security.Principal.WindowsIdentity]::GetCurrent().IsSystem -or
    ![Environment]::Is64BitProcess -or !(Test-Path 'C:\Users\WDAGUtilityAccount') -or
    @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.NetworkInterfaceType -ne 'Loopback' -and $_.OperationalStatus -eq 'Up'
    }).Count) { throw 'Disconnected Windows Sandbox system session required' }
$root = Join-Path $env:ProgramFiles 'ivoraige'
$state = [IO.File]::ReadAllText("$root\maintenance\installation.json") | ConvertFrom-Json
if ($state.scope -ne 'machine' -or $state.active.id -notmatch '^\d+\.\d+\.\d+-[0-9a-f]{12}$') { throw 'Invalid installation' }
$node = Join-Path "$root\versions\$($state.active.id)" 'runtime\node.exe'
# Keep the second session restricted to the test runtime in scripts/windows-node.mjs.
if ((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ne 'b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e') {
    throw 'Unexpected Node runtime'
}
$env:NODE_OPTIONS = ''
$env:NODE_PATH = ''
Set-Location -LiteralPath $env:SystemRoot
& $node -e "const fs = require('node:fs'); const timer = setInterval(() => { if (fs.existsSync('C:/ivoraige-maintenance-ready')) clearInterval(timer) }, 100); setTimeout(() => process.exit(3), 90000).unref()"
exit $LASTEXITCODE
