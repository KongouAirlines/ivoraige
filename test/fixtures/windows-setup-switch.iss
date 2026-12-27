; Experimental fixture. Build both versions from the same six inputs, never from an installed product.
#ifndef Version
  #error Pass /DVersion=1.0.0 or /DVersion=1.0.1
#endif
#define Slot "{app}\versions\" + Version
[Setup]
AppId=IvoraigeProbeInnoSwitch
AppName=IvoraigeProbeInnoSwitch
AppVersion={#Version}
SetupArchitecture=x64
ArchitecturesAllowed=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
UsePreviousPrivileges=no
DefaultDirName={autopf}\IvoraigeProbeInnoSwitch
DisableDirPage=no
UninstallDisplayIcon={#Slot}\ivoraige.exe
UninstallLogMode=append
OutputDir=out
OutputBaseFilename=offline-{#Version}
Compression=lzma2/normal
SolidCompression=yes

[Dirs]
; Also own the empty directory created by the lock fixture, never its unknown contents.
Name: "{#Slot}"; Flags: uninsalwaysuninstall

[Files]
#if Version == "1.0.1"
Source: "upgrade\version.txt"; DestDir: "{#Slot}\app"; Flags: ignoreversion notimestamp
#else
Source: "base\app\version.txt"; DestDir: "{#Slot}\app"; Flags: ignoreversion notimestamp
#endif
Source: "base\runtime\node.exe"; DestDir: "{#Slot}\runtime"; Flags: ignoreversion notimestamp
Source: "web\app\web\index.html"; DestDir: "{#Slot}\app\web"; Flags: ignoreversion notimestamp
Source: "web\app\web\app.js"; DestDir: "{#Slot}\app\web"; Flags: ignoreversion notimestamp
Source: "web\app\web\app.css"; DestDir: "{#Slot}\app\web"; Flags: ignoreversion notimestamp
Source: "base\ivoraige.exe"; DestDir: "{#Slot}"; Flags: ignoreversion notimestamp

; Only reached after [Files]. The subsequent ARP write is a separate operation.
[Registry]
Root: HKA; Subkey: "Software\IvoraigeProbeInnoSwitch"; ValueType: string; ValueName: "ActiveVersion"; ValueData: "{#Version}"; Flags: uninsdeletevalue uninsdeletekeyifempty
