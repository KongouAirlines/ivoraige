; SPDX-License-Identifier: MIT
; Package metadata and payload selection are generated from the same manifest.
#include "package.iss"

[Setup]
AppId=ivoraige
AppName=ivoraige
AppVersion={#ProductVersion}
AppPublisher=KongouAirlines
AppModifyPath="{app}\maintenance\ivoraige-setup.exe" {code:ScopeFlag}
AppPublisherURL=https://github.com/KongouAirlines/ivoraige
SetupArchitecture=x64
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupMutex=Global\ivoraige-setup-windows
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
UsePreviousPrivileges=no
UsePreviousAppDir=no
UsePreviousTasks=no
UsePreviousSetupType=no
DefaultDirName={autopf}\ivoraige
DisableDirPage=no
DisableProgramGroupPage=yes
DirExistsWarning=no
AllowUNCPath=no
CloseApplications=no
RestartApplications=no
ChangesEnvironment=yes
UninstallFilesDir={app}\maintenance
UninstallDisplayName=ivoraige ({code:ScopeName})
UninstallDisplayIcon={app}\ivoraige.exe
SetupIconFile=icon.ico
OutputDir=output
OutputBaseFilename={#OutputName}
WizardStyle=modern dynamic
WizardSmallImageFile=icon.png
WizardImageFile=icon.png
ShowLanguageDialog=auto
ShowComponentSizes=no
AlwaysShowComponentsList=yes
Compression=lzma2/fast
SolidCompression=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "zh"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[LangOptions]
zh.DialogFontName=Microsoft YaHei UI
zh.WelcomeFontName=Microsoft YaHei UI

[Messages]
zh.PrivilegesRequiredOverrideTitle=安装 ivoraige
en.PrivilegesRequiredOverrideInstruction=Who will use ivoraige?
zh.PrivilegesRequiredOverrideInstruction=为谁安装 ivoraige？
en.SelectComponentsLabel2=Choose how you want to use ivoraige. Clear all optional items for command-line use only.
zh.SelectComponentsLabel2=选择使用 ivoraige 的方式。取消所有可选项即可只使用命令行。
en.WizardSelectTasks=Shortcuts and startup
zh.WizardSelectTasks=快捷方式与启动
en.SelectTasksDesc=How would you like to open ivoraige?
zh.SelectTasksDesc=你希望如何打开 ivoraige？
en.SelectTasksLabel2=Choose the shortcuts and system settings you need.
zh.SelectTasksLabel2=按需添加快捷方式和系统设置。
en.FinishedLabel=ivoraige is installed.
zh.FinishedLabel=ivoraige 已安装。
en.FinishedLabelNoIcons=ivoraige is installed.
zh.FinishedLabelNoIcons=ivoraige 已安装。

[CustomMessages]
en.Manage=Manage ivoraige
zh.Manage=管理 ivoraige
en.ManagedVersion=Installed version %1   ·   %2
zh.ManagedVersion=已安装版本 %1　·　%2
en.Preserve=Your projects, plugins and settings will be kept.
zh.Preserve=将保留你的项目、插件和设置。
en.Modify=Change components, shortcuts or startup options
zh.Modify=修改组件、快捷方式和启动选项
en.Repair=Repair program files and keep current options
zh.Repair=修复程序文件，保留现有选项
en.Remove=Uninstall ivoraige
zh.Remove=卸载 ivoraige
en.FixedDir=This copy is already installed elsewhere. Reopen setup without a different folder.
zh.FixedDir=此范围已有安装。请重新打开安装程序，沿用原安装位置。
en.Update=Update to %1 and keep installed options
zh.Update=更新至 %1，保留现有选择
en.UpgradeModify=Update to %1 and change options
zh.UpgradeModify=更新至 %1 并修改安装选项
en.Restore=Return to %1 with the current components
zh.Restore=回退至 %1，沿用当前组件
en.RevertNotice=This restores program files only. Back up your data before continuing. Older versions may not open newer data.
zh.RevertNotice=仅回退程序文件。请先备份数据，旧版可能无法打开新版本写入的内容。
en.Channel=This update uses a different release key. Use an installer from the same source.
zh.Channel=此更新使用了不同的发行密钥。请使用与已安装副本相同来源的安装程序。
en.RestoreFailed=The previous program is incomplete or incompatible. Your current program has been kept.
zh.RestoreFailed=上一个版本的文件不完整或不兼容。已保留现有程序。
en.Stale=Your installation changed after this update was downloaded. Check for updates again.
zh.Stale=下载更新后安装内容已更改。请重新检查更新。
en.FromCache=The downloaded files are missing or invalid. Choose Download update again in update settings.
zh.FromCache=已下载的更新文件缺失或无效。请在更新设置中选择“重新下载更新”。
en.KeepVersion=Use the offline installer for ivoraige %1 to keep this version, or choose a newer installer to update.
zh.KeepVersion=要保留当前版本，请使用 ivoraige %1 完整离线安装包。要升级，请使用新版安装包。
en.NoSource=Could not retrieve valid components for the installed version. Check your connection and try again.
zh.NoSource=无法取得当前版本所需的有效组件。请检查网络后重试。
en.InvalidAction=Choose change, repair, update or an available previous version.
zh.InvalidAction=请选择修改、修复、更新或可用的上一版本。
en.Incomplete=This installer lacks a component you have installed. Use the full installer.
zh.Incomplete=该安装包缺少已选用的组件。请改用完整安装包。
en.Newer=A newer version is installed. Use its installer or open Installed apps.
zh.Newer=已安装更新的版本。请使用对应的安装包，或从“已安装的应用”打开修改。
en.ContinueFirst=Finish the interrupted installation with your original folder and components.
zh.ContinueFirst=继续完成上次中断的安装，沿用原目录和组件。
en.Recovery=Reopen setup to finish an interrupted change.
zh.Recovery=请重新打开安装程序，完成中断的维护操作。
en.CloseIdle=Save your work and close browser tabs first. Setup will close idle ivoraige windows and background processes.
zh.CloseIdle=请先保存工作并关闭相关浏览器标签页。安装程序会关闭空闲的 ivoraige 窗口和后台进程。
en.User=Current user
zh.User=仅当前用户
en.Machine=All users
zh.Machine=所有用户
en.Recommended=Recommended
zh.Recommended=推荐安装
en.Custom=Custom
zh.Custom=自定义
en.Base=Core and command-line tools (required)
zh.Base=基础程序和命令行工具（必需）
en.Desktop=Desktop workbench
zh.Desktop=桌面工作台
en.Web=Web workbench in your browser
zh.Web=Web 工作台（在浏览器中打开）
en.Tray=System tray icon and background controls
zh.Tray=系统托盘图标与后台管理
en.StartMenu=Add to the Start menu
zh.StartMenu=添加到开始菜单
en.DesktopIcon=Create a desktop shortcut
zh.DesktopIcon=创建桌面快捷方式
en.Path=Add the ivoraige command to PATH for new terminals
zh.Path=将 ivoraige 命令加入 PATH（新开的终端生效）
en.Login=Start the tray when I sign in
zh.Login=我登录 Windows 时启动托盘
en.Runtime=Install Microsoft Edge WebView2 Runtime if needed
zh.Runtime=如有需要，安装 Microsoft Edge WebView2 运行时
en.Terms=Microsoft Edge WebView2 Runtime
zh.Terms=Microsoft Edge WebView2 运行时
en.Notice=The desktop needs WebView2. Microsoft updates the shared runtime and may receive diagnostics and SmartScreen security data. Privacy information at https://aka.ms/privacy
zh.Notice=桌面工作台需要 WebView2。微软会更新此共享运行时，并可能接收诊断和 SmartScreen 安全检查数据。隐私说明见 https://aka.ms/privacy
en.Accept=&Agree and install
zh.Accept=同意并安装(&A)
en.Decline=&Back
zh.Decline=返回改选(&B)
en.Scope=Install for %1
zh.Scope=安装范围　%1
en.Size=Download %1   ·   Installed size %2
zh.Size=需下载 %1　·　程序占用 %2
en.External=If needed, Microsoft downloads WebView2 separately. Its download and disk space are additional.
zh.External=如需补装，微软将另行下载 WebView2，下载量与磁盘占用另计。
en.Shared=Shared WebView2 disk space is additional if installation is needed.
zh.Shared=如需补装，共享 WebView2 运行时的磁盘占用另计。
en.Progress=Installing ivoraige
zh.Progress=正在安装 ivoraige
en.Fetch=Downloading the selected components
zh.Fetch=正在下载所选组件
en.Extract=Preparing the selected components
zh.Extract=正在准备所选组件
en.Apply=Verifying and installing the selected components
zh.Apply=正在验证并安装所选组件
en.Microsoft=Installing Microsoft Edge WebView2 Runtime
zh.Microsoft=正在安装 Microsoft Edge WebView2 运行时
en.Launch=Open ivoraige
zh.Launch=启动 ivoraige
en.Cli=ivoraige is installed. Copy this command into PowerShell to get started.
zh.Cli=ivoraige 已安装。复制以下命令到 PowerShell 即可查看用法。
en.BadDir=Choose a new or empty folder where you have permission to install ivoraige.
zh.BadDir=请选择一个有安装权限的新目录或空目录。
en.Exists=The installation record is missing or inconsistent. Check the original folder and reopen its installer.
zh.Exists=安装记录缺失或与原安装位置不符。请检查原目录并重新打开对应安装程序。
en.LinkConflict=An ivoraige shortcut already exists. Move it or clear the corresponding shortcut option.
zh.LinkConflict=已存在同名的 ivoraige 快捷方式。请移走它，或取消对应的快捷方式选项。
en.PathConflict=Another ivoraige command is on PATH or this path cannot be added. Clear the PATH option or resolve the conflict.
zh.PathConflict=PATH 中已有同名命令，或当前目录无法加入 PATH。请取消该选项，或解决冲突后重试。
en.Transfer=Could not download the selected files. Check the connection and try again, or use the offline installer.
zh.Transfer=无法下载所选文件。请检查网络后重试，或改用完整离线安装程序。
en.Stopped=The download was cancelled. Go back to change your selection or retry.
zh.Stopped=已取消下载。可以返回修改选择或重试。
en.BadFiles=Could not verify or unpack the program. Download a fresh installer and retry.
zh.BadFiles=无法验证或解压程序文件。请重新下载安装程序后重试。
en.NeedRuntime=The desktop needs WebView2. Go back to allow its installation, install it separately, or clear the desktop option.
zh.NeedRuntime=桌面工作台需要 WebView2。请返回允许补装，或先自行安装，也可取消桌面工作台。
en.RuntimeFailed=WebView2 installation did not complete. Repair the Microsoft runtime and retry, or clear the desktop option.
zh.RuntimeFailed=WebView2 安装未完成。请修复微软运行时后重试，或取消桌面工作台。
en.WriteFailed=Could not install the files. Check available space and folder permissions, then retry.
zh.WriteFailed=无法写入安装文件。请检查可用空间与目录权限后重试。
en.Busy=ivoraige is still in use. Save your edits, close browser tabs, wait for tasks to finish and retry. Other users may also be using this installation.
zh.Busy=ivoraige 仍在使用中。请保存编辑、关闭相关浏览器标签页并等待任务结束后重试。全机安装也可能正由其他账户使用。
en.WindowBusy=ivoraige is still in use. Save unsaved work and close any settings windows. If another user has this copy open, ask them to exit first.
zh.WindowBusy=ivoraige 仍在使用中。请保存编辑并关闭设置窗口。若有其他用户正在使用此安装，请先让其退出。
en.HostBusy=ivoraige is still in use. Finish active tasks and close browser tabs using the workbench, then retry.
zh.HostBusy=ivoraige 仍在使用中。请等待任务完成并关闭正在使用工作台的浏览器标签页，然后重试。
en.SessionFailed=Could not check or open the program with standard user privileges. Try again as the current user.
zh.SessionFailed=无法在普通用户权限下检查或打开程序。请以当前用户身份重试。
en.LoginFailed=Setup will finish without changing sign-in startup. Check for another ivoraige startup shortcut and try again from the tray.
zh.LoginFailed=本次安装会继续，登录启动保持原样。请检查是否已有其他 ivoraige 启动快捷方式，再从托盘重试。
en.RemoveFailed=Could not verify or remove this installation. Check folder permissions and close ivoraige before retrying.
zh.RemoveFailed=无法核对或移除此安装。请检查目录权限并关闭 ivoraige 后重试。
en.RollbackFailed=Some installation files could not be removed. Close ivoraige and check the selected folder.
zh.RollbackFailed=部分安装文件未能撤销。请关闭 ivoraige 并检查所选目录。

[Types]
Name: "recommended"; Description: "{cm:Recommended}"
Name: "custom"; Description: "{cm:Custom}"; Flags: iscustom

[Components]
Name: "base"; Description: "{cm:Base}"; Types: recommended custom; Flags: fixed
#if HasDesktop
Name: "desktop"; Description: "{cm:Desktop}"; Types: recommended
#endif
#if HasWeb
#if HasDesktop
Name: "web"; Description: "{cm:Web}"
#else
Name: "web"; Description: "{cm:Web}"; Types: recommended
#endif
#endif
#if HasTray
Name: "tray"; Description: "{cm:Tray}"; Types: recommended
#endif

[Tasks]
Name: "startmenu"; Description: "{cm:StartMenu}"; Check: HasGui
Name: "desktopicon"; Description: "{cm:DesktopIcon}"; Check: HasGui; Flags: unchecked
Name: "addpath"; Description: "{cm:Path}"; Flags: unchecked
#if HasTray
Name: "login"; Description: "{cm:Login}"; Components: tray; Flags: unchecked
#endif
#if HasDesktop && HasWebView2
Name: "webview2"; Description: "{cm:Runtime}"; Components: desktop; Check: OfferRuntime
#endif

[Dirs]
; The worker creates these before Inno starts its own file log. Inno
; removes logged directories only when empty, after removing its files.
Name: "{app}"; Flags: uninsalwaysuninstall; Check: CreatedRoot
Name: "{app}\maintenance"; Flags: uninsalwaysuninstall

[Files]
#include "files.iss"

[Icons]
Name: "{autoprograms}\ivoraige"; Filename: "{app}\ivoraige.exe"; Tasks: startmenu; Check: CreateStart; Flags: uninsneveruninstall
Name: "{autodesktop}\ivoraige"; Filename: "{app}\ivoraige.exe"; Tasks: desktopicon; Check: CreateDesktop; Flags: uninsneveruninstall

[Registry]
Root: HKA; Subkey: "Software\ivoraige\Install"; ValueType: string; ValueName: "InstallId"; ValueData: "{code:InstallationId}"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKA; Subkey: "Software\ivoraige\Install"; ValueType: string; ValueName: "InstallLocation"; ValueData: "{app}"; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\ivoraige\Install"; ValueType: string; ValueName: "Revision"; ValueData: "{code:Revision}"; Flags: uninsdeletevalue; Check: FirstInstall
Root: HKA; Subkey: "Software\ivoraige\Install"; ValueType: string; ValueName: "Shortcuts"; ValueData: "{code:ShortcutSelection}"; Flags: uninsdeletevalue; Check: FirstInstall
Root: HKA; Subkey: "Software\ivoraige\Install"; ValueType: string; ValueName: "PathAdded"; ValueData: "{code:PathOrigin}"; Flags: uninsdeletevalue; Check: AddBin; AfterInstall: AppendBin

[Run]
Filename: "{app}\maintenance\ivoraige-maintenance.exe"; Parameters: "{code:LaunchAfterSetup}"; Description: "{cm:Launch}"; Check: HasGui; Flags: postinstall skipifsilent runasoriginaluser nowait

[Code]
const
  ProductKey = 'Software\ivoraige';
  InstallKey = 'Software\ivoraige\Install';
  ArpKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\ivoraige_is1';
  RuntimeKey = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Maintenance = '{app}\maintenance\ivoraige-maintenance.exe';
  Worker = '{tmp}\worker.exe';
#if Online
  Mode = 'online';
#else
  Mode = 'offline';
#endif

var
  Transfer: TDownloadWizardPage;
  Work: TOutputMarqueeProgressWizardPage;
  Identity, Target, Origin: String;
  Manage: TInputOptionWizardPage;
  PreviousId, PreviousRevision, PreviousEntries, PreviousOrigin, PriorTasks, PreviousLinks: String;
  FirstPlan: String;
  ResumingFirst, MarkedFirst: Boolean;
  SameVersion, DownloadAll: Boolean;
  CachedUpdate, ResumeWorkbench: Boolean;
  RestoreIndex: Integer;
  RestoreVersion: String;
  Existing, Removing, TasksSet, PreserveTasks, PriorStart, PriorDesktop, HadPath, HadLogin: Boolean;
  Extracted, Downloaded: TStringList;
  Integrated, BinAdded, RepairRuntime, Fetching: Boolean;

function HasFlag(Name: String): Boolean;
var
  I: Integer;
begin
  Result := True;
  for I := 1 to ParamCount do
    if Uppercase(ParamStr(I)) = '/' + Name then Exit;
  Result := False;
end;

function Restoring: Boolean;
begin
  Result := Existing and (RestoreIndex > 0) and (Manage.SelectedValueIndex = RestoreIndex);
end;

function KeepingOptions: Boolean;
begin
  Result := Existing and ((Manage.SelectedValueIndex = 1) or Restoring);
end;

function WorkerAction: String;
begin
  if Restoring then Result := 'restore'
  else if Existing and not SameVersion and KeepingOptions then Result := 'update'
  else Result := 'install';
end;

function GetCurrentProcessId: Cardinal;
  external 'GetCurrentProcessId@kernel32.dll stdcall';

function SetupPid(Param: String): String;
begin
  Result := IntToStr(GetCurrentProcessId);
end;

function LaunchAfterSetup(Param: String): String;
begin
  { Returning to an icon after maintenance is not a first manual open. }
  if Existing and WizardIsComponentSelected('tray') and not WizardIsComponentSelected('web or desktop') then
    Result := 'launch-tray ' + SetupPid('')
  else Result := 'launch ' + SetupPid('');
end;

function Scope: String;
begin
  if IsAdminInstallMode then Result := 'machine' else Result := 'user';
end;

function ScopeFlag(Param: String): String;
begin
  if IsAdminInstallMode then Result := '/ALLUSERS' else Result := '/CURRENTUSER';
end;

function Revision(Param: String): String;
begin
  Result := GetIniString('Install', 'Revision', '', ExpandConstant('{tmp}\result.ini'));
end;

function ScopeName(Param: String): String;
begin
  if IsAdminInstallMode then Result := CustomMessage('Machine') else Result := CustomMessage('User');
end;

function CreatedRoot: Boolean;
begin
  Result := GetIniString('Install', 'Created', '', ExpandConstant('{tmp}\result.ini')) = '1';
end;

function InstallationId(Param: String): String;
begin
  Result := Identity;
end;

function HasGui: Boolean;
begin
  Result := WizardIsComponentSelected('web or desktop or tray');
end;

function OfferRuntime: Boolean;
var
  Version: String;
begin
  Result := RepairRuntime or not
    ((RegQueryStringValue(HKLM32, RuntimeKey, 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0')) or
     (not IsAdminInstallMode and RegQueryStringValue(HKCU, RuntimeKey, 'pv', Version) and
      (Version <> '') and (Version <> '0.0.0.0')));
end;

function WantsRuntime: Boolean;
begin
  Result := WizardIsComponentSelected('desktop') and WizardIsTaskSelected('webview2');
end;

function Conflict: String;
var
  Find: TFindRec;
begin
  Result := CustomMessage('Exists');
  if Existing or ResumingFirst then begin
    if PathSame(Target, WizardDirValue) then Result := '';
    Exit;
  end;
  if RegKeyExists(HKA, InstallKey) or RegKeyExists(HKA, ArpKey) then Exit;
  Result := CustomMessage('BadDir');
  if FileExists(Target) then Exit;
  if DirExists(Target) and FindFirst(AddBackslash(Target) + '*', Find) then
  try
    repeat
      if (Find.Name <> '.') and (Find.Name <> '..') then Exit;
    until not FindNext(Find);
  finally
    FindClose(Find);
  end;
  Result := '';
end;

function OwnedLink(const Location: String): Boolean;
var
  Path: String;
  Shell, Link: Variant;
begin
  Result := False;
  Path := ExpandConstant(Location) + '\ivoraige.lnk';
  if not FileExists(Path) then Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(Path);
    Result := PathSame(Link.TargetPath, AddBackslash(Target) + 'ivoraige.exe') and (Link.Arguments = '');
  except
    Result := False;
  end;
end;

function OpenShortcut(Path: String; Access, Share: Cardinal; Security: NativeUInt;
  Creation, Attributes: Cardinal; Template: NativeUInt): NativeInt;
  external 'CreateFileW@kernel32.dll stdcall';
function ReleaseShortcut(Handle: NativeInt): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

function LinkAvailable(const Location: String): Boolean;
var
  Handle: NativeInt;
begin
  { DELETE access checks sharing before any changes, without deleting. }
  Handle := OpenShortcut(ExpandConstant(Location) + '\ivoraige.lnk', $10000, 7, 0, 3, $200000, 0);
  Result := Handle <> -1;
  if Result then ReleaseShortcut(Handle);
end;

function CanRemoveLink(const Location: String): Boolean;
var
  Path: String;
begin
  Path := ExpandConstant(Location) + '\ivoraige.lnk';
  Result := not FileExists(Path) or LinkAvailable(Location);
end;

procedure RemoveLink(const Location: String);
begin
  if OwnedLink(Location) and not DeleteFile(ExpandConstant(Location) + '\ivoraige.lnk') then
    RaiseException(CustomMessage('Busy'));
end;

function FirstInstall: Boolean;
begin
  Result := not Existing;
end;

function CreateStart: Boolean;
begin
  Result := not Existing and HasGui and not PriorStart;
end;

function CreateDesktop: Boolean;
begin
  Result := not Existing and HasGui and not PriorDesktop;
end;

function LinkTaken(const Location: String): Boolean;
var
  Link: String;
begin
  Link := ExpandConstant(Location) + '\ivoraige';
  if (Existing or ResumingFirst) and (((Location = '{autoprograms}') and PriorStart) or
      ((Location = '{autodesktop}') and PriorDesktop)) and OwnedLink(Location) then begin
    Result := False;
    Exit;
  end;
  Result := FileExists(Link + '.lnk') or DirExists(Link + '.lnk') or FileExists(Link + '.url');
end;

function Bin: String;
begin
  Result := AddBackslash(Target) + 'bin';
end;

function EnvironmentKey: String;
begin
  if IsAdminInstallMode then Result := 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
  else Result := 'Environment';
end;

{ Read the native type without expanding other applications' variables. }
function ValueType(Root: HKEY; Subkey, Name: String; Flags: Cardinal; var Kind: Cardinal;
  Data, Size: NativeUInt): Integer;
  external 'RegGetValueW@advapi32.dll stdcall';

function ReadPath(var Value: String; var Kind: Cardinal): Boolean;
var
  Root: HKEY;
  Code: Integer;
begin
  if IsAdminInstallMode then Root := HKLM else Root := HKCU;
  Value := '';
  Kind := 0;
  Code := ValueType(Root, EnvironmentKey, 'Path', $10000006, Kind, 0, 0);
  Result := (Code = 2) or ((Code = 0) and RegQueryStringValue(Root, EnvironmentKey, 'Path', Value));
end;

function WritePath(const Value: String; Kind: Cardinal): Boolean;
begin
  if Kind = 1 then Result := RegWriteStringValue(HKA, EnvironmentKey, 'Path', Value)
  else Result := RegWriteExpandStringValue(HKA, EnvironmentKey, 'Path', Value);
end;

function ContainsBin(Value: String): Boolean;
var
  P: Integer;
begin
  Result := True;
  Value := Value + ';';
  while Value <> '' do begin
    P := Pos(';', Value);
    if PathSame(RemoveBackslashUnlessRoot(RemoveQuotes(Trim(Copy(Value, 1, P-1)))), Bin) then Exit;
    Delete(Value, 1, P);
  end;
  Result := False;
end;

function IntegrationConflict: String;
var
  Value, Search: String;
  Kind: Cardinal;
begin
  Result := CustomMessage('Busy');
  if Existing and (((PreviousLinks[1] = '1') and not (HasGui and WizardIsTaskSelected('startmenu')) and
       not CanRemoveLink('{autoprograms}')) or
      ((PreviousLinks[2] = '1') and not (HasGui and WizardIsTaskSelected('desktopicon')) and
       not CanRemoveLink('{autodesktop}'))) then Exit;
  Result := CustomMessage('LinkConflict');
  if HasGui and ((WizardIsTaskSelected('startmenu') and LinkTaken('{autoprograms}')) or
      (WizardIsTaskSelected('desktopicon') and LinkTaken('{autodesktop}'))) then Exit;

  Origin := '';
  if WizardIsTaskSelected('addpath') then begin
    Result := CustomMessage('PathConflict');
    Search := GetEnv('PATH');
    if (Pos(';', Bin) > 0) or (Pos('%', Bin) > 0) or not ReadPath(Value, Kind) or
       ((FileSearch('ivoraige.exe', Search) <> '') and
        not ((Existing or ResumingFirst) and PathSame(FileSearch('ivoraige.exe', Search), Bin + '\ivoraige.exe'))) or (FileSearch('ivoraige.cmd', Search) <> '') or
       (FileSearch('ivoraige.com', Search) <> '') or (FileSearch('ivoraige.bat', Search) <> '') or
       (FileSearch('ivoraige.ps1', Search) <> '') then Exit;
    if ResumingFirst and ContainsBin(Value) then Origin := PreviousOrigin
    else if not ContainsBin(Value) and not ContainsBin(Search) then begin
      if Kind = 0 then Origin := 'new'
      else if Copy(Value, Length(Value), 1) = ';' then Origin := 'tail'
      else Origin := 'append';
    end;
  end;
  Result := '';
end;

function AddBin: Boolean;
begin
  Result := (not Existing) and (Origin <> '');
end;

function PathOrigin(Param: String): String;
begin
  Result := Origin;
end;

procedure AppendBin;
var
  Value: String;
  Kind: Cardinal;
begin
  if not ReadPath(Value, Kind) then RaiseException(CustomMessage('PathConflict'));
  if ContainsBin(Value) then begin
    if ResumingFirst then Exit;
    RaiseException(CustomMessage('PathConflict'));
  end;
  if (Value <> '') and (Copy(Value, Length(Value), 1) <> ';') then Value := Value + ';';
  BinAdded := WritePath(Value + Bin, Kind);
  if not BinAdded then RaiseException(CustomMessage('PathConflict'));
end;

procedure RemoveBin;
var
  Value: String;
  Kind: Cardinal;
  P: Integer;
begin
  if not ReadPath(Value, Kind) then RaiseException(CustomMessage('PathConflict'));
  P := Pos(';' + Bin + ';', ';' + Value + ';');
  if P = 0 then Exit;
  { Remove only our exact token, preserving subsequent changes. }
  if P = 1 then Delete(Value, 1, Length(Bin)+1)
  else if (Origin = 'tail') and (P+Length(Bin) > Length(Value)) then Delete(Value, P, Length(Bin))
  else Delete(Value, P-1, Length(Bin)+1);
  if (Value = '') and (Origin = 'new') then begin
    if not RegDeleteValue(HKA, EnvironmentKey, 'Path') then RaiseException(CustomMessage('PathConflict'));
  end else if not WritePath(Value, Kind) then RaiseException(CustomMessage('PathConflict'));
end;

{ Reuse only completed transfers from this wizard. The worker authenticates
  the selected inputs before publishing, including on a retry. }
function Available(Files: TStringList; FileName: String): Boolean;
begin
  Result := (Files.IndexOf(FileName) >= 0) and FileExists(ExpandConstant('{tmp}\') + FileName);
end;

procedure StageSetupFile(FileName: String);
begin
  if Available(Extracted, FileName) then Exit;
  ExtractTemporaryFile(FileName);
  Extracted.Add(FileName);
end;

{ A staged update contains the original selection. A user may still
  request additional components in the interactive wizard. }
function PreviousComponent(const Name: String): Boolean;
begin
  Result := False;
  if not Existing then Exit;
  if Name = 'pages' then Result := (PreviousEntries[1] = '1') or (PreviousEntries[2] = '1')
  else if Name = 'desktop' then Result := PreviousEntries[2] = '1'
  else if Name = 'tray' then Result := PreviousEntries[3] = '1'
  else Result := (Name = 'runtime') or (Name = 'cli');
end;

function ReuseComponent(const Name: String): Boolean;
begin
  Result := Existing and SameVersion and not DownloadAll and
    (Manage.SelectedValueIndex <> 1) and PreviousComponent(Name);
end;

{ A shortcut change or removal needs only files that this installation
  already owns. The update site may have advanced to a different version. }
function LocalChange: Boolean;
begin
  Result := ResumingFirst;
  if Result then Exit;
#if Online
  if not ReuseComponent('cli') or Restoring or WantsRuntime then Exit;
  Result := (not WizardIsComponentSelected('web or desktop') or PreviousComponent('pages')) and
    (not WizardIsComponentSelected('desktop') or PreviousComponent('desktop')) and
    (not WizardIsComponentSelected('tray') or PreviousComponent('tray'));
#endif
end;

function FromCandidate(const Name: String): Boolean;
begin
  Result := CachedUpdate and ((Name = 'catalog') or PreviousComponent(Name));
end;

function PendingDownload(Name, FileName: String; Bytes: Int64): Int64;
begin
  if FromCandidate(Name) or Restoring or LocalChange or Available(Downloaded, FileName) then Result := 0 else Result := Bytes;
end;

procedure FetchSetupFile(Name, Url, FileName: String);
begin
  if Available(Downloaded, FileName) then Exit;
  if FromCandidate(Name) then begin
    { Accept only generated names beside the signed updater. The worker
      checks the catalog and component bytes in the private setup folder. }
    if not CopyFile(ExpandConstant('{src}\') + FileName, ExpandConstant('{tmp}\') + FileName, False) then
      RaiseException(CustomMessage('FromCache'));
    Downloaded.Add(FileName);
    Exit;
  end;
  { Inno's DownloadTemporaryFile wrapper supplies progress and cancellation. }
  Fetching := True;
  Transfer.Clear;
  Transfer.Add(Url, FileName, '');
  Transfer.Show;
  try
    Transfer.Download;
    Downloaded.Add(FileName);
    Fetching := False;
  finally
    Transfer.Hide;
  end;
end;

#include "payload.iss"

function SizeLabel(Bytes: Int64): String;
begin
  Result := Format('%.1f MiB', [Bytes / 1048576.0]);
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo,
  MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
var
  Download, Installed: Int64;
begin
  PayloadSize(WizardIsComponentSelected('web'), WizardIsComponentSelected('desktop'),
    WizardIsComponentSelected('tray'), Download, Installed);
  if Restoring then begin
    Result := FmtMessage(CustomMessage('Restore'), [RestoreVersion]) + NewLine + MemoDirInfo + NewLine +
      MemoComponentsInfo + NewLine + NewLine + CustomMessage('RevertNotice') + NewLine + CustomMessage('CloseIdle');
    Exit;
  end;
  Result := FmtMessage(CustomMessage('Scope'), [ScopeName('')]) + NewLine +
    FmtMessage(CustomMessage('Size'), [SizeLabel(Download), SizeLabel(Installed)]) + NewLine;
  if ResumingFirst then Result := CustomMessage('ContinueFirst') + NewLine + NewLine + Result
  else if WantsRuntime then begin
#if Online
    Result := Result + CustomMessage('External') + NewLine;
#else
    Result := Result + CustomMessage('Shared') + NewLine;
#endif
  end;
  Result := Result + NewLine + MemoDirInfo + NewLine + NewLine + MemoComponentsInfo;
  if MemoTasksInfo <> '' then Result := Result + NewLine + NewLine + MemoTasksInfo;
  if Existing then Result := Result + NewLine + NewLine + CustomMessage('CloseIdle');
end;

#if HasDesktop && HasWebView2
function AuthorizeRuntime: Boolean;
var
  Form: TSetupForm;
  Notice: TNewStaticText;
  Terms: TNewMemo;
  Back, Accept: TNewButton;
begin
  if WizardSilent then begin
    Result := ExpandConstant('{param:ACCEPTWEBVIEW2|0}') = '1';
    Exit;
  end;
  StageSetupFile('WebView2-Terms.txt');
  Form := CreateCustomForm(610, 424, False, True);
  try
    Form.Caption := CustomMessage('Terms');
    Notice := TNewStaticText.Create(Form);
    Notice.Parent := Form;
    Notice.AutoSize := False;
    Notice.WordWrap := True;
    Notice.SetBounds(ScaleX(14), ScaleY(12), Form.ClientWidth - ScaleX(28), ScaleY(68));
    Notice.Caption := CustomMessage('Notice');
    Terms := TNewMemo.Create(Form);
    Terms.Parent := Form;
    Terms.ReadOnly := True;
    Terms.ScrollBars := ssVertical;
    Terms.WordWrap := True;
    Terms.SetBounds(Notice.Left, ScaleY(80), Notice.Width, Form.ClientHeight - ScaleY(132));
    Terms.Lines.LoadFromFile(ExpandConstant('{tmp}\WebView2-Terms.txt'));
    Back := TNewButton.Create(Form);
    Back.Parent := Form;
    Back.SetBounds(Notice.Left, Form.ClientHeight - ScaleY(39), ScaleX(110), ScaleY(26));
    Back.Caption := CustomMessage('Decline');
    Back.Cancel := True;
    Back.ModalResult := mrCancel;
    Accept := TNewButton.Create(Form);
    Accept.Parent := Form;
    Accept.SetBounds(Form.ClientWidth - ScaleX(190), Back.Top, ScaleX(176), Back.Height);
    Accept.Caption := CustomMessage('Accept');
    Accept.ModalResult := mrOk;
    Result := Form.ShowModal = mrOk;
  finally
    Form.Free;
  end;
end;
#endif

function Flag(Value: Boolean): String;
begin
  if Value then Result := '1' else Result := '0';
end;

function ShortcutSelection(Param: String): String;
begin
  Result := Flag(HasGui and WizardIsTaskSelected('startmenu')) +
    Flag(HasGui and WizardIsTaskSelected('desktopicon'));
end;

function Destination: String;
begin
  Result := Scope + ' "' + Target + '" ';
end;

function WorkerError(Code: Integer): String;
begin
  case Code of
    10: Result := CustomMessage('BadDir');
    11: Result := CustomMessage('Exists');
    12: Result := CustomMessage('BadFiles');
    13, 17: Result := CustomMessage('NeedRuntime');
    14: Result := CustomMessage('RuntimeFailed');
    16: Result := CustomMessage('Busy');
    18: Result := CustomMessage('SessionFailed');
    19: Result := CustomMessage('Newer');
    21: Result := CustomMessage('WindowBusy');
    22: Result := CustomMessage('HostBusy');
    23: Result := CustomMessage('Channel');
    24: Result := CustomMessage('RestoreFailed');
  else
    Result := CustomMessage('WriteFailed');
  end;
end;

function RunWorker(const Action, Choices: String): Integer;
var
  Code: Integer;
begin
  if Exec(ExpandConstant(Worker), Action + ' ' + Destination + Choices,
      ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Code) then Result := Code
  else Result := 15;
end;

function Rollback: Boolean;
begin
  Result := True;
  if Identity = '' then Exit;
  if not ResumingFirst then Result := RunWorker('rollback', Identity) = 0;
  if Result then begin
    Identity := '';
    if MarkedFirst then RegDeleteValue(HKA, ProductKey, 'PendingInstall');
    MarkedFirst := False;
  end;
end;

procedure Progress(const Key: String);
begin
  Work.SetText(CustomMessage(Key), '');
  Work.Animate;
end;

function SourceHelp: String;
begin
  Result := CustomMessage('NoSource') + #13#10 +
    FmtMessage(CustomMessage('KeepVersion'), ['{#ProductVersion}']);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Web, Desktop, Tray, Runtime: Boolean;
  Choices, Bits: String;
  Code: Integer;
begin
  if Identity <> '' then begin
    Result := CustomMessage('RollbackFailed');
    Exit;
  end;
  { Inno recreates the task list after components are resolved. Silent and
    repair paths can reach this point without displaying the tasks page. }
  if ResumingFirst or (PreserveTasks and (WizardSilent or KeepingOptions)) then
    WizardSelectTasks(PriorTasks);
  if Existing then Log('Maintenance tasks: ' + PriorTasks + ' -> ' + WizardSelectedTasks(False));
  if not Existing then Target := ExpandConstant('{app}');
  Result := Conflict;
  if Result <> '' then Exit;
  Result := IntegrationConflict;
  if Result <> '' then Exit;
  Web := WizardIsComponentSelected('web');
  Desktop := WizardIsComponentSelected('desktop');
  Tray := WizardIsComponentSelected('tray');
  Runtime := WantsRuntime;
  Bits := Flag(Web) + Flag(Desktop) + Flag(Tray);
  Choices := Mode + ' ' + Bits + ' ' + Flag(Runtime);

  if Existing then Choices := Choices + ' ' + PreviousId + ' ' + PreviousRevision;
  Fetching := False;
  Work.Show;
  try
    try
      Progress('Extract');
      ExtractPayload(Web, Desktop, Tray, False);
      Progress('Apply');
      if ResumingFirst then Code := RunWorker('recover', PreviousId + ' ' + PreviousRevision + ' ' + Bits)
      else if LocalChange then Code := RunWorker('reuse', Choices)
      else Code := RunWorker(WorkerAction, Choices);
#if Online
      if (Code = 20) and Existing and not DownloadAll then begin
        DownloadAll := True;
        Progress('Fetch');
        ExtractPayload(Web, Desktop, Tray, False);
        Progress('Apply');
        Code := RunWorker('install', Choices);
      end;
#endif
      if (Code = 0) or (Code = 17) then begin
        Identity := GetIniString('Install', 'InstallId', '', ExpandConstant('{tmp}\result.ini'));
        if Length(Identity) <> 36 then begin
          Identity := '';
          Result := CustomMessage('RollbackFailed');
          Exit;
        end;
      end;
#if HasDesktop && HasWebView2
      if (Code = 17) and Runtime and AuthorizeRuntime then begin
        Progress('Microsoft');
        ExtractRuntime;
        Code := RunWorker('resume', Choices);
      end;
#endif
      if (Code = 0) and not Existing and not ResumingFirst then begin
        { Only publish a new program after setup can find it again. The user
          who resumes a shared installation may be a different user. }
        FirstPlan := Identity + '|' + Revision('') + '|' + Bits + '|' + ShortcutSelection('') + '|' +
          Origin + '|' + Flag(not IsAdminInstallMode and Tray and WizardIsTaskSelected('login')) + '|' + Target;
        MarkedFirst := RegWriteStringValue(HKA, ProductKey, 'PendingInstall', FirstPlan);
        if MarkedFirst then Code := RunWorker('publish', Identity + ' ' + Revision('') + ' ' + Bits)
        else Code := 15;
      end;
      if Code <> 0 then begin
        Result := WorkerError(Code);
        if Code = 12 then begin
          Downloaded.Clear;
          if CachedUpdate then Result := CustomMessage('FromCache')
          else if SameVersion and (Mode = 'online') then Result := SourceHelp;
        end;
        if Code = 13 then RepairRuntime := True;
      end;
    except
      if Fetching and Transfer.AbortedByUser then Result := CustomMessage('Stopped')
      else if Fetching and SameVersion then Result := SourceHelp
      else if Fetching then Result := CustomMessage('Transfer')
      else if CachedUpdate then Result := CustomMessage('FromCache')
      else Result := CustomMessage('BadFiles');
    end;
  finally
    if (Result <> '') and not Rollback then Result := CustomMessage('RollbackFailed');
    Work.Hide;
  end;
end;

#include "maintenance.iss"

procedure InitializeWizard;
begin
  Extracted := TStringList.Create;
  Downloaded := TStringList.Create;
  Transfer := CreateDownloadPage(CustomMessage('Progress'), CustomMessage('Fetch'), nil);
  Transfer.ShowBaseNameInsteadOfUrl := True;
  Work := CreateOutputMarqueeProgressPage(CustomMessage('Progress'), CustomMessage('Extract'));
  { Only the manifest knows the sizes of the separately installed components. }
  WizardForm.DiskSpaceLabel.Visible := False;
  WizardForm.ComponentsDiskSpaceLabel.Visible := False;
  ExistingInstallation;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
  Download, Installed: Int64;
begin
  if CurStep <> ssPostInstall then Exit;
  Integrated := True;
  if MarkedFirst or ResumingFirst then RegDeleteValue(HKA, ProductKey, 'PendingInstall');
  FinishChange;
  { Inno counts its own files only. Include the selected program in Installed apps. }
  PayloadSize(WizardIsComponentSelected('web'), WizardIsComponentSelected('desktop'),
    WizardIsComponentSelected('tray'), Download, Installed);
  RegWriteDWordValue(HKA, ArpKey, 'EstimatedSize', (Installed + 1023) div 1024);
  if not Existing and WizardIsComponentSelected('tray') and WizardIsTaskSelected('login') then
    if not ExecAsOriginalUser(ExpandConstant(Maintenance), 'login-add', Target,
        SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      SuppressibleMsgBox(CustomMessage('LoginFailed'), mbError, MB_OK, IDOK);
end;

function GetSystemMenu(Window: HWND; Revert: Boolean): NativeUInt;
  external 'GetSystemMenu@user32.dll stdcall';
function EnableMenuItem(Menu: NativeUInt; Item, Flags: Cardinal): Boolean;
  external 'EnableMenuItem@user32.dll stdcall';

procedure FinishWithoutLaunch(Sender: TObject; var CanClose: Boolean);
begin
  { Follow the normal Finish path, without the optional postinstall action. }
  CanClose := False;
  if WizardForm.RunList.Items.Count > 0 then WizardForm.RunList.Checked[0] := False;
  PostMessage(WizardForm.NextButton.Handle, $00F5, 0, 0); { BM_CLICK }
end;

procedure CurPageChanged(CurPageID: Integer);
var
  Command: TNewEdit;
  Path: String;
begin
  if (CurPageID = wpSelectTasks) and PreserveTasks and not TasksSet then begin
    WizardSelectTasks(PriorTasks);
    TasksSet := True;
  end;
  if CurPageID <> wpFinished then Exit;
  { The product mark is square. Keep its proportions at the current scale. }
  with WizardForm.WizardBitmapImage2 do begin
    SetBounds((Width - ScaleX(90)) div 2, (Height - ScaleX(90)) div 2, ScaleX(90), ScaleX(90));
  end;
  { Inno disables Close when it hides the Cancel button on the last page. }
  WizardForm.OnCloseQuery := @FinishWithoutLaunch;
  EnableMenuItem(GetSystemMenu(WizardForm.Handle, False), $F060, 0); { SC_CLOSE }
  if HasGui then Exit;
  WizardForm.FinishedLabel.Caption := CustomMessage('Cli');
  WizardForm.FinishedLabel.AdjustHeight;
  Command := TNewEdit.Create(WizardForm);
  Command.Parent := WizardForm.FinishedPage;
  Command.Left := WizardForm.FinishedLabel.Left;
  Command.Width := WizardForm.FinishedLabel.Width;
  Command.Top := WizardForm.FinishedLabel.Top + WizardForm.FinishedLabel.Height + ScaleY(24);
  Command.ReadOnly := True;
  Path := ExpandConstant('{app}\bin\ivoraige.exe');
  StringChangeEx(Path, '''', '''''', True);
  Command.Text := '& ''' + Path + ''' --help';
end;

procedure DeinitializeSetup;
var
  Code: Integer;
  Path: String;
begin
  if Removing then begin
    Path := Uninstaller;
    if (Path = '') or not Exec(Path, '', '', SW_SHOW, ewNoWait, Code) then
      SuppressibleMsgBox(CustomMessage('RemoveFailed'), mbError, MB_OK, IDOK);
  end;
  if Extracted <> nil then Extracted.Free;
  if Downloaded <> nil then Downloaded.Free;
  if not Integrated then begin
    if BinAdded and not Existing then RemoveBin;
    if not Rollback then begin
      SuppressibleMsgBox(CustomMessage('RollbackFailed'), mbError, MB_OK, IDOK);
      Exit;
    end;
  end;
  { Only a full interactive launch handed off by the user updater may
    reopen. Even a failed update must not swallow that launch. }
  if ResumeWorkbench and not FileExists(AddBackslash(Target) + 'maintenance\change.json') then
    ExecAsOriginalUser(AddBackslash(Target) + 'maintenance\ivoraige-maintenance.exe',
      'launch ' + SetupPid(''), Target, SW_HIDE, ewNoWait, Code);
end;

function RunMaintenance(const Action: String): Boolean;
var
  Location: String;
  Code: Integer;
begin
  Code := 0;
  Target := ExpandConstant('{app}');
  Result := RegQueryStringValue(HKA, InstallKey, 'InstallLocation', Location) and
    PathSame(Location, Target) and RegQueryStringValue(HKA, InstallKey, 'InstallId', Identity) and
    (Length(Identity) = 36) and
    Exec(ExpandConstant(Maintenance), Action + ' ' + Destination + Identity, Target,
      SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
  if not Result then begin
    if (Code = 16) or (Code = 21) or (Code = 22) then SuppressibleMsgBox(WorkerError(Code), mbError, MB_OK, IDOK)
    else SuppressibleMsgBox(CustomMessage('RemoveFailed'), mbError, MB_OK, IDOK);
  end;
end;

function InitializeUninstall: Boolean;
begin
  Result := RunMaintenance('check');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep <> usUninstall then Exit;
  if RegQueryStringValue(HKA, InstallKey, 'Shortcuts', PreviousLinks) and (Length(PreviousLinks) = 2) and
      (((PreviousLinks[1] = '1') and not CanRemoveLink('{autoprograms}')) or
       ((PreviousLinks[2] = '1') and not CanRemoveLink('{autodesktop}'))) then begin
    SuppressibleMsgBox(CustomMessage('Busy'), mbError, MB_OK, IDOK);
    Abort;
  end;
  if not RunMaintenance('remove') then Abort;
  if RegQueryStringValue(HKA, InstallKey, 'Shortcuts', PreviousLinks) and (Length(PreviousLinks) = 2) then begin
    if PreviousLinks[1] = '1' then RemoveLink('{autoprograms}');
    if PreviousLinks[2] = '1' then RemoveLink('{autodesktop}');
  end;
  if RegQueryStringValue(HKA, InstallKey, 'PathAdded', Origin) then begin
    RemoveBin;
    { The PATH option can first be selected during a later modification. }
    RegDeleteValue(HKA, InstallKey, 'PathAdded');
  end;
end;
