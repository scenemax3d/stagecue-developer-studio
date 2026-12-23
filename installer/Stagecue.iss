#ifndef StudioLanguage
#ifdef HebrewOnly
#define StudioLanguage "he"
#else
#define StudioLanguage "en"
#endif
#endif
#define WebViewSetup "MicrosoftEdgeWebView2Setup.exe"
[Setup]
#ifdef HebrewOnly
AppId={{34F7950C-A5D0-4E13-BDF0-6A0BB1882511}
AppName=Stagecue Developer Studio (Hebrew)
DefaultDirName={localappdata}\Programs\Stagecue-Hebrew
DefaultGroupName=Stagecue Hebrew
AppVersion=1.1.1
VersionInfoVersion=1.1.1.0
#else
AppId={{BF4188C7-B2BE-456D-A843-4F740C366C61}
AppName=Stagecue Developer Studio
DefaultDirName={localappdata}\Programs\Stagecue
DefaultGroupName=Stagecue
AppVersion=1.5.1
#endif
PrivilegesRequired=lowest
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
MinVersion=10.0.19041
OutputDir=..\release
#ifdef HebrewOnly
  #if StudioLanguage == "he"
OutputBaseFilename=Stagecue-Setup-HebrewOnly-x64
  #else
OutputBaseFilename=Stagecue-Setup-HebrewOnly-{#StudioLanguage}-x64
  #endif
#elif StudioLanguage == "he"
OutputBaseFilename=Stagecue-Setup-x64
#else
OutputBaseFilename=Stagecue-Setup-{#StudioLanguage}-x64
#endif
Compression=zip/3
SolidCompression=no
UninstallDisplayIcon={app}\Stagecue.exe
#ifdef HebrewOnly
AppMutex=Local\Stagecue.RehearsalStudio.Hebrew
#else
AppMutex=Local\Stagecue.RehearsalStudio
#endif
WizardStyle=modern
[Files]
#ifdef HebrewOnly
Source: "..\packaging\payload-hebrew\*"; Excludes: "\online_scenes.py,__pycache__\*,*.pyc"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
#else
Source: "..\packaging\payload\*"; Excludes: "\online_scenes.py,__pycache__\*,*.pyc,\models\hebrew\*,\models\tts\*,\hebrew-only.marker"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
#endif
Source: "..\packaging\cache\{#WebViewSetup}"; DestDir: "{tmp}"; Flags: dontcopy nocompression
[InstallDelete]
Type: files; Name: "{app}\online_scenes.py"
Type: files; Name: "{app}\__pycache__\online_scenes.*.pyc"
Type: files; Name: "{group}\Stagecue Rehearsal Studio.lnk"
#ifdef HebrewOnly
Type: files; Name: "{group}\Stagecue Rehearsal Studio (Hebrew).lnk"
#else
; Remove known Hebrew ASR payload files left by older multilingual installs.
Type: files; Name: "{app}\models\hebrew\encoder.int8.onnx"
Type: files; Name: "{app}\models\hebrew\decoder.int8.onnx"
Type: files; Name: "{app}\models\hebrew\joiner.int8.onnx"
Type: files; Name: "{app}\models\hebrew\tokens.txt"
Type: files; Name: "{app}\models\hebrew\README.md"
Type: dirifempty; Name: "{app}\models\hebrew"
Type: files; Name: "{app}\models\tts\he_IL-noa-medium.onnx"
Type: files; Name: "{app}\models\tts\he_IL-noa-medium.onnx.json"
Type: files; Name: "{app}\models\tts\pocket-tts-english-ipa.onnx"
Type: files; Name: "{app}\models\tts\model.onnx"
Type: dirifempty; Name: "{app}\models\tts"
#endif
[Icons]
#ifdef HebrewOnly
Name: "{group}\Stagecue Developer Studio (Hebrew)"; Filename: "{app}\Stagecue.exe"
#else
Name: "{group}\Stagecue Developer Studio"; Filename: "{app}\Stagecue.exe"
#endif
[Run]
Filename: "{app}\Stagecue.exe"; Description: "Open Stagecue Developer Studio"; Flags: nowait postinstall skipifsilent
[Code]
// Keep application files outside both per-user workspaces.
function PathsOverlap(A, B: String): Boolean;
begin
  A := AddBackslash(ExpandFileName(A));
  B := AddBackslash(ExpandFileName(B));
  Result := (CompareText(Copy(A, 1, Length(B)), B) = 0) or
            (CompareText(Copy(B, 1, Length(A)), A) = 0);
end;

function HasWebView: Boolean;
var V: String; K: String;
begin
  K := 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Result := (RegQueryStringValue(HKLM32,K,'pv',V) or RegQueryStringValue(HKCU32,K,'pv',V)) and (V <> '') and (V <> '0.0.0.0');
end;
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer;
begin
  Result := '';
  if PathsOverlap(ExpandConstant('{app}'), ExpandConstant('{localappdata}\Stagecue\Workspace')) or
     PathsOverlap(ExpandConstant('{app}'), ExpandConstant('{localappdata}\Stagecue-Multilingual\Workspace')) or
     PathsOverlap(ExpandConstant('{app}'), ExpandConstant('{localappdata}\Stagecue-Hebrew\Workspace')) then begin
    Result := 'Choose an application folder outside the Stagecue workspace, where your imported adventures are stored.';
    Exit;
  end;
  if FileExists(ExpandConstant('{app}\Stagecue.exe')) then begin
#ifdef HebrewOnly
    if not FileExists(ExpandConstant('{app}\hebrew-only.marker')) then begin
#else
    if FileExists(ExpandConstant('{app}\hebrew-only.marker')) then begin
#endif
      Result := 'The other Stagecue edition is installed here. Choose a separate application folder.';
      Exit;
    end;
  end;
  if not HasWebView then begin
    ExtractTemporaryFile('{#WebViewSetup}');
    if not Exec(ExpandConstant('{tmp}\{#WebViewSetup}'),'/silent /install','',SW_HIDE,ewWaitUntilTerminated,Code) or (Code <> 0) then
      Result := 'WebView2 installation failed. Exit code ' + IntToStr(Code);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    SaveStringToFile(ExpandConstant('{app}\studio\interface-default.js'), 'window.stagecueDefaultLanguage = "{#StudioLanguage}";', False);
end;
