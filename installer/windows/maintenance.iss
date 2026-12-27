// SPDX-License-Identifier: MIT
// Existing registrations are scoped. Never infer an installation from an
// arbitrary folder or import the preferences of a different Windows user.
function HasSwitch(Name: String): Boolean;
var
  I: Integer;
begin
  Result := True;
  for I := 1 to ParamCount do
    if Pos('/' + Name + '=', Uppercase(ParamStr(I))) = 1 then Exit;
  Result := False;
end;

function InitializeSetup: Boolean;
begin
  Existing := RegKeyExists(HKA, InstallKey);
  Result := Existing = RegKeyExists(HKA, ArpKey);
  if Existing then
    Result := Result and RegQueryStringValue(HKA, InstallKey, 'InstallId', PreviousId) and
      (Length(PreviousId) = 36) and (Pos('"',PreviousId) = 0) and RegQueryStringValue(HKA, InstallKey, 'InstallLocation', Target) and
      (Target <> '') and (Pos('"', Target) = 0) and DirExists(Target);
#if Manager
  Result := Result and Existing;
#endif
  if not Existing and HasSwitch('ACTION') then Result := False;
  if not Result then SuppressibleMsgBox(CustomMessage('Exists'), mbError, MB_OK, IDOK);
end;

function OptionName(const Name: String; Selected: Boolean): String;
begin
  if Selected then Result := Name else Result := '!' + Name;
end;

function Repairing: Boolean;
begin
  Result := Existing and (Manage.SelectedValueIndex = 1);
end;

procedure RestoreSelection;
begin
  WizardSelectComponents('base,' + OptionName('web', PreviousEntries[1] = '1') + ',' +
    OptionName('desktop', PreviousEntries[2] = '1') + ',' + OptionName('tray', PreviousEntries[3] = '1'));
end;

function Uninstaller: String;
var
  Path: String;
begin
  Result := '';
  if not RegQueryStringValue(HKA, ArpKey, 'UninstallString', Path) then Exit;
  Path := RemoveQuotes(Path);
  if not PathSame(ExtractFileDir(Path), AddBackslash(Target) + 'maintenance') or
     not FileExists(Path) or (Lowercase(ExtractFileName(Path)) <> 'unins000.exe') then Exit;
  Result := Path;
end;

procedure ExistingInstallation;
var
  State, Applied, Action, Path: String;
  Code: Integer;
begin
  if not Existing then Exit;
  if HasSwitch('DIR') and not PathSame(WizardDirValue, Target) then
    RaiseException(CustomMessage('FixedDir'));
  WizardForm.DirEdit.Text := Target;
  StageSetupFile('worker.exe');
  if not RegQueryStringValue(HKA, InstallKey, 'Revision', Applied) or (Length(Applied) <> 36) or
      (Pos('"', Applied) <> 0) then Applied := '-';
  Code := RunWorker('inspect', PreviousId + ' ' + Applied);
  if Code <> 0 then RaiseException(WorkerError(Code));
  State := ExpandConstant('{tmp}\existing.ini');
  SameVersion := GetIniString('Install', 'Version', '', State) = '{#ProductVersion}';
  PreviousRevision := GetIniString('Install', 'Revision', '', State);
  PreviousEntries := GetIniString('Install', 'Entries', '', State);
  if (Length(PreviousRevision) <> 36) or (Length(PreviousEntries) <> 3) then
    RaiseException(CustomMessage('Exists'));
  if ((PreviousEntries[1] = '1') and ({#HasWeb} = 0)) or
     ((PreviousEntries[2] = '1') and ({#HasDesktop} = 0)) or
     ((PreviousEntries[3] = '1') and ({#HasTray} = 0)) then
    RaiseException(CustomMessage('Incomplete'));
  Manage := CreateInputOptionPage(wpWelcome, CustomMessage('Manage'),
    FmtMessage(CustomMessage('ManagedVersion'), [GetIniString('Install', 'Version', '', State), ScopeName('')]),
    Target + #13#10#13#10 + CustomMessage('Preserve'), True, False);
  Manage.Add(CustomMessage('Modify'));
  Manage.Add(CustomMessage('Repair'));
  Path := Uninstaller;
  if Path <> '' then Manage.Add(CustomMessage('Remove'));
  Action := Lowercase(ExpandConstant('{param:ACTION|modify}'));
  if Action = 'modify' then Manage.SelectedValueIndex := 0
  else if Action = 'repair' then Manage.SelectedValueIndex := 1
  else RaiseException(CustomMessage('InvalidAction'));
  if Repairing or not HasSwitch('COMPONENTS') then RestoreSelection;
  if not RegQueryStringValue(HKA, InstallKey, 'Shortcuts', PreviousLinks) or
      (Length(PreviousLinks) <> 2) then PreviousLinks := '00';
  PriorStart := (PreviousLinks[1] = '1') and OwnedLink('{autoprograms}');
  PriorDesktop := (PreviousLinks[2] = '1') and OwnedLink('{autodesktop}');
  HadPath := RegQueryStringValue(HKA, InstallKey, 'PathAdded', PreviousOrigin) and (PreviousOrigin <> '');
  HadLogin := (PreviousEntries[3] = '1') and
    ExecAsOriginalUser(AddBackslash(Target) + 'maintenance\ivoraige-maintenance.exe', 'login-check', Target, SW_HIDE,
      ewWaitUntilTerminated, Code) and (Code = 0);
  PriorTasks := OptionName('startmenu', PreviousLinks[1] = '1') +
    ',' + OptionName('desktopicon', PreviousLinks[2] = '1') +
    ',' + OptionName('addpath', HadPath) + ',' + OptionName('login', HadLogin) + ',webview2';
  PreserveTasks := Repairing or not (HasSwitch('TASKS') or HasSwitch('MERGETASKS'));
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := ((PageID = wpSelectComponents) and (WizardForm.ComponentsList.Items.Count = 1)) or
    (Existing and (PageID = wpSelectDir)) or
    (Repairing and ((PageID = wpSelectComponents) or (PageID = wpSelectTasks)));
end;

procedure CancelButtonClick(CurPageID: Integer; var Cancel, Confirm: Boolean);
begin
  if Removing or (Existing and (CurPageID = Manage.ID)) then begin
    Cancel := True;
    Confirm := False;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: String;
begin
  Result := True;
  if Existing and (CurPageID = Manage.ID) then begin
    if Manage.SelectedValueIndex = 2 then begin
      Removing := True;
      Result := False;
      WizardForm.Close;
    end else if Repairing then begin
      RestoreSelection;
      WizardSelectTasks(PriorTasks);
    end;
    Exit;
  end;
  if CurPageID = wpSelectDir then begin
    Target := WizardDirValue;
    Problem := Conflict;
    Result := Problem = '';
    if not Result then SuppressibleMsgBox(Problem, mbError, MB_OK, IDOK);
  end;
end;

procedure FinishChange;
var
  Code: Integer;
begin
  if not Existing then Exit;
  if PriorStart and not (HasGui and WizardIsTaskSelected('startmenu')) then RemoveLink('{autoprograms}');
  if PriorDesktop and not (HasGui and WizardIsTaskSelected('desktopicon')) then RemoveLink('{autodesktop}');
  if HadPath and not WizardIsTaskSelected('addpath') then begin
    Origin := PreviousOrigin;
    RemoveBin;
    RegDeleteValue(HKA, InstallKey, 'PathAdded');
  end;
  if HadLogin and WizardIsComponentSelected('tray') and not WizardIsTaskSelected('login') then
    ExecAsOriginalUser(ExpandConstant(Maintenance), 'login-remove', Target,
      SW_HIDE, ewWaitUntilTerminated, Code);
  Code := RunWorker('finalize', Identity);
  if Code <> 0 then RaiseException(CustomMessage('Recovery'));
end;
