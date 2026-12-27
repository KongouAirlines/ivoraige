// SPDX-License-Identifier: MIT
// Existing installs touch shortcuts, PATH and login only after Inno has
// replaced its own files. Persist the intent first, and Revision last.
// Reopening setup can replay every step without inspecting another profile.

function TakeField(var S: String): String;
var
  P: Integer;
begin
  P := Pos('|', S);
  if P = 0 then RaiseException(CustomMessage('Recovery'));
  Result := Copy(S, 1, P-1);
  Delete(S, 1, P);
end;

function ValidLinks(Value: String): Boolean;
begin
  Result := (Length(Value) = 2) and (Value[1] in ['0', '1']) and (Value[2] in ['0', '1']);
end;

function ValidOrigin(Value: String): Boolean;
begin
  Result := (Value = '') or (Value = 'new') or (Value = 'tail') or (Value = 'append');
end;

procedure ApplyLink(Location: String; Owned, Wanted: Boolean);
var
  Path: String;
begin
  if not Wanted then begin
    if Owned then RemoveLink(Location);
    Exit;
  end;
  if OwnedLink(Location) then Exit;
  Path := ExpandConstant(Location) + '\ivoraige';
  if FileExists(Path + '.lnk') or DirExists(Path + '.lnk') or FileExists(Path + '.url') then
    RaiseException(CustomMessage('LinkConflict'));
  CreateShellLink(Path + '.lnk', '', AddBackslash(Target) + 'ivoraige.exe', '', Target, '', 0, SW_SHOWNORMAL);
  if not OwnedLink(Location) then RaiseException(CustomMessage('Recovery'));
end;

procedure ApplyPath(Old, Desired: String);
var
  Value: String;
  Kind: Cardinal;
begin
  if (Old = '') and (Desired = '') then Exit;
  if not ReadPath(Value, Kind) then RaiseException(CustomMessage('PathConflict'));
  if Desired <> '' then begin
    if not ContainsBin(Value) then AppendBin;
    if not RegWriteStringValue(HKA, InstallKey, 'PathAdded', Desired) then
      RaiseException(CustomMessage('Recovery'));
  end else begin
    Origin := Old;
    RemoveBin;
    if RegValueExists(HKA, InstallKey, 'PathAdded') and not RegDeleteValue(HKA, InstallKey, 'PathAdded') then
      RaiseException(CustomMessage('Recovery'));
  end;
end;

function UserLogin(const Action: String): Boolean;
var
  Code: Integer;
begin
  Result := ExecAsOriginalUser(AddBackslash(Target) + 'maintenance\ivoraige-maintenance.exe',
    Action, Target, SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

procedure ApplyIntegration(Plan: String; Recovering: Boolean);
var
  Next, OldLinks, Links, OldPath, NewPath: String;
begin
  Next := TakeField(Plan);
  OldLinks := TakeField(Plan);
  Links := TakeField(Plan);
  OldPath := TakeField(Plan);
  NewPath := TakeField(Plan);
  if (Length(Next) <> 36) or (Pos('"', Next) > 0) or not ValidLinks(OldLinks) or
    not ValidLinks(Links) or not ValidOrigin(OldPath) or not ValidOrigin(NewPath) or
    ((Plan <> 'login') and (Plan <> 'keep')) then RaiseException(CustomMessage('Recovery'));
  if Recovering and (RunWorker('integration', PreviousId + ' ' + Next) <> 0) then
    RaiseException(CustomMessage('Recovery'));
  ApplyLink('{autoprograms}', OldLinks[1] = '1', Links[1] = '1');
  ApplyLink('{autodesktop}', OldLinks[2] = '1', Links[2] = '1');
  ApplyPath(OldPath, NewPath);
  if (Plan = 'login') and not UserLogin('login-apply') then
    SuppressibleMsgBox(CustomMessage('LoginFailed'), mbInformation, MB_OK, IDOK);
  if not RegWriteStringValue(HKA, ArpKey, 'DisplayVersion',
      GetIniString('Install', 'Version', '{#ProductVersion}', ExpandConstant('{tmp}\result.ini'))) or
    not RegWriteStringValue(HKA, InstallKey, 'Shortcuts', Links) or
    not RegWriteStringValue(HKA, InstallKey, 'Revision', Next) or
    not RegDeleteValue(HKA, InstallKey, 'PendingIntegration') then
    RaiseException(CustomMessage('Recovery'));
end;

procedure FinishChange;
var
  Code: Integer;
  Plan, Path, Login: String;
  WantsLogin: Boolean;
begin
  if not Existing then Exit;
  WantsLogin := WizardIsComponentSelected('tray') and WizardIsTaskSelected('login');
  Login := 'keep';
  if HadLogin <> WantsLogin then begin
    if WantsLogin then Login := 'login-plan-add' else Login := 'login-plan-remove';
    if UserLogin(Login) then Login := 'login'
    else begin
      Login := 'keep';
      SuppressibleMsgBox(CustomMessage('LoginFailed'), mbInformation, MB_OK, IDOK);
    end;
  end;
  Path := '';
  if WizardIsTaskSelected('addpath') then begin
    Path := Origin;
    if (Path = '') and HadPath then Path := PreviousOrigin;
  end;
  Plan := Revision('') + '|' + PreviousLinks + '|' + ShortcutSelection('') + '|' +
    PreviousOrigin + '|' + Path + '|' + Login;
  if not RegWriteStringValue(HKA, InstallKey, 'PendingIntegration', Plan) then
    RaiseException(CustomMessage('Recovery'));
  ApplyIntegration(Plan, False);
  Code := RunWorker('finalize', Identity);
  if Code <> 0 then RaiseException(CustomMessage('Recovery'));
end;
