param(
    [string]$Archive = "$PSScriptRoot\..\out\VoxelHelper-1.0-RC3-Windows-x64.zip",
    [string]$NodeExe = (Get-Command node.exe -ErrorAction Stop).Source,
    [string]$NodeLicense = "$PSScriptRoot\..\out\installer-runtime\node-official.txt",
    [string]$Compiler,
    [switch]$IsolatedCheck
)
$ErrorActionPreference = 'Stop'
if (!$Compiler) {
    $Compiler = @(
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
        "$([Environment]::GetFolderPath('ProgramFilesX86'))\Inno Setup 6\ISCC.exe"
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (!$Compiler) { throw 'Inno Setup 6 compiler not found. Specify -Compiler.' }
if ((Get-FileHash -LiteralPath $Archive).Hash -ne 'A0A748A2AC2AD47EB42DBDDA40D84399C9193619DE121A5B97E1139838DC82C7') {
    throw 'Expected the verified Voxel Helper 1.0 RC3 x64 archive.'
}
if ((Get-FileHash -LiteralPath $NodeExe).Hash -ne '63C259C81E5D472B5F11C8D506070130CB04A1ECF84B80377A34ED6EC9048088') {
    throw 'Expected the official Windows x64 Node.js 24.14.0 executable.'
}
if ((Get-FileHash -LiteralPath $NodeLicense).Hash -ne '4573185D56580DA2B890BA34A85A409257640F1C5632EADE4300137266194D18') {
    throw 'Use the unmodified LICENSE from https://raw.githubusercontent.com/nodejs/node/v24.14.0/LICENSE'
}
$stage = Join-Path $env:TEMP ('vhk-inno-' + [guid]::NewGuid().ToString('N'))
$out = [IO.Path]::GetFullPath("$PSScriptRoot\..\out")
$options = @()
if ($IsolatedCheck) {
    $options += '/DIsolatedCheck'
    $out = Join-Path $out 'installer-check'
}
New-Item -ItemType Directory -Force -Path $out | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $Archive).Path, $stage)
# RC3.1 retains the verified RC3 catalog and tools. Run Build-Studio.cmd first.
Copy-Item -LiteralPath "$PSScriptRoot\..\out\VoxelStudio.exe" -Destination "$stage\VoxelHelper\out\VoxelStudio.exe" -Force
Copy-Item -LiteralPath "$PSScriptRoot\..\desktop\VoxelStudio.ico" -Destination "$stage\VoxelHelper\desktop\VoxelStudio.ico"
Copy-Item -LiteralPath "$PSScriptRoot\..\README.md" -Destination "$stage\VoxelHelper\README.md" -Force
Copy-Item -LiteralPath "$PSScriptRoot\..\docs\studio.md" -Destination "$stage\VoxelHelper\docs\studio.md" -Force
Copy-Item -LiteralPath $NodeExe -Destination "$stage\node.exe"
Copy-Item -LiteralPath $NodeLicense -Destination "$stage\LICENSE-node.txt"
& $Compiler /Q @options "/DKitDir=$stage\VoxelHelper" "/DNodeDir=$stage" "/DOutputDirPath=$out" "$PSScriptRoot\VoxelStudio.iss"
if ($LASTEXITCODE) { throw "ISCC failed with exit code $LASTEXITCODE" }
Get-Item -LiteralPath "$out\VoxelStudio-Setup-1.0-RC3.1-x64.exe" | Select-Object FullName, Length
