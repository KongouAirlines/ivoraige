; SPDX-License-Identifier: MIT
; Package metadata and payload selection are generated from the same manifest.
#include "package.iss"

[Setup]
AppId=ivoraige
AppName=ivoraige
AppVersion={#ProductVersion}
AppPublisher=KongouAirlines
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
ShowLanguageDialog=auto
ShowComponentSizes=no
AlwaysShowComponentsList=yes
Compression=lzma2/fast
SolidCompression=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "zh"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Messages]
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
en.Exists=ivoraige is already installed for this scope. Open Installed apps in Windows Settings to manage it.
zh.Exists=此范围内已安装 ivoraige。请在 Windows 设置的“已安装的应用”中管理现有安装。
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
en.Busy=Close ivoraige, including the tray and background tasks, and retry.
zh.Busy=请关闭 ivoraige，包括托盘和后台任务，然后重试。
en.SessionFailed=Could not check or open the program with standard user privileges. Try again as the current user.
zh.SessionFailed=无法在普通用户权限下检查或打开程序。请以当前用户身份重试。
en.LoginFailed=ivoraige is installed, but sign-in startup could not be enabled. Try enabling it from the tray.
zh.LoginFailed=ivoraige 已安装，但未能启用登录启动。可在托盘中重试。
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
Name: "{autoprograms}\ivoraige"; Filename: "{app}\ivoraige.exe"; Tasks: startmenu; Check: HasGui
Name: "{autodesktop}\ivoraige"; Filename: "{app}\ivoraige.exe"; Tasks: desktopicon; Check: HasGui

[Registry]
Root: HKA; Subkey: "Software\ivoraige\Install"; ValueType: string; ValueName: "InstallId"; ValueData: "{code:InstallationId}"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKA; Subkey: "Software\ivoraige\Install"; ValueType: string; ValueName: "InstallLocation"; ValueData: "{app}"; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\ivoraige\Install"; ValueType: string; ValueName: "PathAdded"; ValueData: "{code:PathOrigin}"; Flags: uninsdeletevalue; Check: AddBin; AfterInstall: AppendBin

[Run]
Filename: "{app}\maintenance\ivoraige-maintenance.exe"; Parameters: "launch {code:SetupPid}"; Description: "{cm:Launch}"; Check: HasGui; Flags: postinstall skipifsilent runasoriginaluser nowait

[Code]
const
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
  Extracted, Downloaded: TStringList;
  Integrated, BinAdded, RepairRuntime, Fetching: Boolean;

function GetCurrentProcessId: Cardinal;
  external 'GetCurrentProcessId@kernel32.dll stdcall';

function SetupPid(Param: String): String;
begin
  Result := IntToStr(GetCurrentProcessId);
end;

function Scope: String;
begin
  if IsAdminInstallMode then Result := 'machine' else Result := 'user';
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

function LinkTaken(const Location: String): Boolean;
var
  Link: String;
begin
  Link := ExpandConstant(Location) + '\ivoraige';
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
  Result := CustomMessage('LinkConflict');
  if HasGui and ((WizardIsTaskSelected('startmenu') and LinkTaken('{autoprograms}')) or
      (WizardIsTaskSelected('desktopicon') and LinkTaken('{autodesktop}'))) then Exit;

  Origin := '';
  if WizardIsTaskSelected('addpath') then begin
    Result := CustomMessage('PathConflict');
    Search := GetEnv('PATH');
    if (Pos(';', Bin) > 0) or (Pos('%', Bin) > 0) or not ReadPath(Value, Kind) or
       (FileSearch('ivoraige.exe', Search) <> '') or (FileSearch('ivoraige.cmd', Search) <> '') or
       (FileSearch('ivoraige.com', Search) <> '') or (FileSearch('ivoraige.bat', Search) <> '') or
       (FileSearch('ivoraige.ps1', Search) <> '') then Exit;
    if not ContainsBin(Value) and not ContainsBin(Search) then begin
      if Kind = 0 then Origin := 'new'
      else if Copy(Value, Length(Value), 1) = ';' then Origin := 'tail'
      else Origin := 'append';
    end;
  end;
  Result := '';
end;

function AddBin: Boolean;
begin
  Result := Origin <> '';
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
  if not ReadPath(Value, Kind) or ContainsBin(Value) then RaiseException(CustomMessage('PathConflict'));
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
  if not ReadPath(Value, Kind) then Exit;
  P := Pos(';' + Bin + ';', ';' + Value + ';');
  if P = 0 then Exit;
  { Remove only our exact token, preserving subsequent changes. }
  if P = 1 then Delete(Value, 1, Length(Bin)+1)
  else if (Origin = 'tail') and (P+Length(Bin) > Length(Value)) then Delete(Value, P, Length(Bin))
  else Delete(Value, P-1, Length(Bin)+1);
  if (Value = '') and (Origin = 'new') then RegDeleteValue(HKA, EnvironmentKey, 'Path')
  else WritePath(Value, Kind);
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

function PendingDownload(FileName: String; Bytes: Int64): Int64;
begin
  if Available(Downloaded, FileName) then Result := 0 else Result := Bytes;
end;

procedure FetchSetupFile(Url, FileName: String);
begin
  if Available(Downloaded, FileName) then Exit;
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
  Result := FmtMessage(CustomMessage('Scope'), [ScopeName('')]) + NewLine +
    FmtMessage(CustomMessage('Size'), [SizeLabel(Download), SizeLabel(Installed)]) + NewLine;
  if WantsRuntime then begin
#if Online
    Result := Result + CustomMessage('External') + NewLine;
#else
    Result := Result + CustomMessage('Shared') + NewLine;
#endif
  end;
  Result := Result + NewLine + MemoDirInfo + NewLine + NewLine + MemoComponentsInfo;
  if MemoTasksInfo <> '' then Result := Result + NewLine + NewLine + MemoTasksInfo;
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
  Result := RunWorker('rollback', Identity) = 0;
  if Result then Identity := '';
end;

procedure Progress(const Key: String);
begin
  Work.SetText(CustomMessage(Key), '');
  Work.Animate;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Web, Desktop, Tray, Runtime: Boolean;
  Choices: String;
  Code: Integer;
begin
  if Identity <> '' then begin
    Result := CustomMessage('RollbackFailed');
    Exit;
  end;
  Target := ExpandConstant('{app}');
  Result := Conflict;
  if Result <> '' then Exit;
  Result := IntegrationConflict;
  if Result <> '' then Exit;
  Web := WizardIsComponentSelected('web');
  Desktop := WizardIsComponentSelected('desktop');
  Tray := WizardIsComponentSelected('tray');
  Runtime := WantsRuntime;
  Choices := Mode + ' ' + Flag(Web) + Flag(Desktop) + Flag(Tray) + ' ' + Flag(Runtime);

  Fetching := False;
  Work.Show;
  try
    try
      Progress('Extract');
      ExtractPayload(Web, Desktop, Tray, False);
      Progress('Apply');
      Code := RunWorker('install', Choices);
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
      if Code <> 0 then begin
        Result := WorkerError(Code);
        if Code = 12 then Downloaded.Clear;
        if Code = 13 then RepairRuntime := True;
      end;
    except
      if Fetching and Transfer.AbortedByUser then Result := CustomMessage('Stopped')
      else if Fetching then Result := CustomMessage('Transfer')
      else Result := CustomMessage('BadFiles');
    end;
  finally
    if (Result <> '') and not Rollback then Result := CustomMessage('RollbackFailed');
    Work.Hide;
  end;
end;

function InitializeSetup: Boolean;
begin
  Result := not RegKeyExists(HKA, InstallKey) and not RegKeyExists(HKA, ArpKey);
  if not Result then SuppressibleMsgBox(CustomMessage('Exists'), mbError, MB_OK, IDOK);
end;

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
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = wpSelectComponents) and (WizardForm.ComponentsList.Items.Count = 1);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: String;
begin
  Result := True;
  if CurPageID = wpSelectDir then begin
    Target := WizardDirValue;
    Problem := Conflict;
    Result := Problem = '';
    if not Result then SuppressibleMsgBox(Problem, mbError, MB_OK, IDOK);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
  Download, Installed: Int64;
begin
  if CurStep <> ssPostInstall then Exit;
  Integrated := True;
  { Inno counts its own files only. Include the selected program in Installed apps. }
  PayloadSize(WizardIsComponentSelected('web'), WizardIsComponentSelected('desktop'),
    WizardIsComponentSelected('tray'), Download, Installed);
  RegWriteDWordValue(HKA, ArpKey, 'EstimatedSize', (Installed + 1023) div 1024);
  if WizardIsComponentSelected('tray') and WizardIsTaskSelected('login') then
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
  if CurPageID <> wpFinished then Exit;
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
begin
  if Extracted <> nil then Extracted.Free;
  if Downloaded <> nil then Downloaded.Free;
  if Integrated then Exit;
  if BinAdded then RemoveBin;
  if not Rollback then SuppressibleMsgBox(CustomMessage('RollbackFailed'), mbError, MB_OK, IDOK);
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
    if Code = 16 then SuppressibleMsgBox(CustomMessage('Busy'), mbError, MB_OK, IDOK)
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
  if not RunMaintenance('remove') then Abort;
  if RegQueryStringValue(HKA, InstallKey, 'PathAdded', Origin) then RemoveBin;
end;
