# Executed by Windows Sandbox at interactive logon, never by the staging process.
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or -not [Environment]::UserInteractive) {
    throw 'An interactive Windows Sandbox login is required.'
}
if (Get-ChildItem -LiteralPath C:\Results -Force | Select-Object -First 1) {
    throw 'Use a new, empty result directory.'
}

$report = [ordered]@{
    build = [Environment]::OSVersion.Version.Build
    phase = 'extracting'
    probeExit = $null
}
function Save-GuestStatus {
    $report | ConvertTo-Json | Set-Content -LiteralPath C:\Results\guest.json -Encoding UTF8
}
Save-GuestStatus
try {
    $kit = Join-Path $env:LOCALAPPDATA 'ivoraige-offline-kit'
    New-Item -ItemType Directory -Path $kit | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xf C:\Input\offline.zip -C $kit
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath "$kit\media" -PathType Container)) {
        throw 'Could not extract an offline setup archive.'
    }
    $report.phase = 'interacting'
    Save-GuestStatus
    & "$PSHOME\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Input\setup-journey-windows.ps1 -Setup "$kit\ivoraige-setup.exe" -Results C:\Results
    $report.probeExit = $LASTEXITCODE
    $report.phase = 'finished'
} finally {
    Save-GuestStatus
}
