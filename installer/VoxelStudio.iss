; Compile with ISCC /DKitDir=... /DNodeDir=... /DOutputDirPath=... VoxelStudio.iss
#define Title "Voxel Studio"
#define Release "1.2.0"

[Setup]
AppId={{39D02765-C509-4C5E-89F4-9E408C837382}
AppName={#Title}
AppVersion={#Release}
AppPublisher=kxtfn
AppPublisherURL=https://github.com/kxtfn/voxel-helper-kit
VersionInfoVersion={#Release}.0
VersionInfoProductVersion={#Release}.0
VersionInfoDescription=Voxel Studio Setup
DefaultDirName={%LOCALAPPDATA}\Programs\VoxelStudio
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
AllowNoIcons=yes
WizardStyle=modern
OutputDir={#OutputDirPath}
OutputBaseFilename=VoxelStudio-Setup-{#Release}-x64
SetupIconFile={#KitDir}\desktop\VoxelStudio.ico
Compression=lzma2/fast
SolidCompression=yes
UninstallDisplayIcon={app}\out\VoxelStudio.exe,0
SetupLogging=yes
ChangesAssociations=no
CloseApplications=no
RestartApplications=no
#ifdef IsolatedCheck
Uninstallable=yes
CreateUninstallRegKey=no
UsePreviousAppDir=no
UsePreviousTasks=no
UsePreviousLanguage=no
#endif

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#KitDir}\out\VoxelStudio.exe"; DestDir: "{app}\out"; Flags: ignoreversion
Source: "{#NodeDir}\node.exe"; DestDir: "{app}\out"; Flags: ignoreversion
Source: "{#NodeDir}\LICENSE-node.txt"; DestDir: "{app}\out"; Flags: ignoreversion
Source: "{#KitDir}\tools\*"; DestDir: "{app}\tools"; Flags: ignoreversion recursesubdirs
Source: "{#KitDir}\docs\*"; DestDir: "{app}\docs"; Flags: ignoreversion recursesubdirs
Source: "{#KitDir}\unity\*"; DestDir: "{app}\unity"; Flags: ignoreversion recursesubdirs
Source: "{#KitDir}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#KitDir}\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#KitDir}\SKILL.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#KitDir}\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#KitDir}\Start-Studio.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#KitDir}\Connect-Codex.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#KitDir}\.mcp.json"; DestDir: "{app}"; Flags: onlyifdoesntexist uninsneveruninstall
; These are editable project sources. Do not overwrite or uninstall user work.
Source: "{#KitDir}\voxel.config.json"; DestDir: "{app}"; Flags: onlyifdoesntexist uninsneveruninstall
Source: "{#KitDir}\example\*"; DestDir: "{app}\example"; Flags: onlyifdoesntexist uninsneveruninstall recursesubdirs

#ifndef IsolatedCheck
[Icons]
Name: "{autoprograms}\{#Title}"; Filename: "{app}\out\VoxelStudio.exe"; WorkingDir: "{app}"; IconFilename: "{app}\out\VoxelStudio.exe"; IconIndex: 0
Name: "{autodesktop}\{#Title}"; Filename: "{app}\out\VoxelStudio.exe"; WorkingDir: "{app}"; IconFilename: "{app}\out\VoxelStudio.exe"; IconIndex: 0; Tasks: desktopicon

[Run]
Filename: "{app}\out\VoxelStudio.exe"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,{#Title}}"; Flags: nowait postinstall skipifsilent
#endif
