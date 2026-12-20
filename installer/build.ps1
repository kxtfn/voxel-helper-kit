param(
    [string]$Archive = "$PSScriptRoot\..\out\VoxelHelper-1.2.0-Source.zip",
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
if ((Get-FileHash -LiteralPath $NodeExe).Hash -ne '63C259C81E5D472B5F11C8D506070130CB04A1ECF84B80377A34ED6EC9048088') {
    throw 'Expected the official Windows x64 Node.js 24.14.0 executable.'
}
if ((Get-FileHash -LiteralPath $NodeLicense).Hash -ne '4573185D56580DA2B890BA34A85A409257640F1C5632EADE4300137266194D18') {
    throw 'Use the unmodified LICENSE from https://raw.githubusercontent.com/nodejs/node/v24.14.0/LICENSE'
}
$temp = (Resolve-Path -LiteralPath $env:TEMP).Path
$stage = Join-Path $temp ('vhk-inno-' + [guid]::NewGuid().ToString('N'))
$out = [IO.Path]::GetFullPath("$PSScriptRoot\..\out")
$options = @()
if ($IsolatedCheck) {
    $options += '/DIsolatedCheck'
    $out = Join-Path $out 'installer-check'
}
New-Item -ItemType Directory -Force -Path $out | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    # Keep code, project data, documentation and binary from the same source archive.
    [IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $Archive).Path, $stage)
    $kit = Join-Path $stage 'VoxelHelper'
    $package = Get-Content -LiteralPath "$kit\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($package.name -ne 'voxel-helper-kit' -or $package.version -ne '1.2.0') {
        throw "Expected voxel-helper-kit 1.2.0 in $Archive"
    }
    foreach ($relative in @('out\VoxelStudio.exe', 'desktop\VoxelStudio.ico', 'Connect-Codex.cmd',
            '.mcp.json', 'docs\mcp.md', 'tools\voxel_mcp.mjs', 'tools\voxel_tools.mjs',
            'tools\voxel_catalog.mjs', 'tools\voxel_drafts.mjs')) {
        if ((Get-FileHash -LiteralPath "$kit\$relative").Hash -ne (Get-FileHash -LiteralPath "$PSScriptRoot\..\$relative").Hash) {
            throw "$relative differs from the verified release build. Recreate the source archive."
        }
    }
    Copy-Item -LiteralPath $NodeExe -Destination "$stage\node.exe"
    Copy-Item -LiteralPath $NodeLicense -Destination "$stage\LICENSE-node.txt"
    & $Compiler /Q @options "/DKitDir=$kit" "/DNodeDir=$stage" "/DOutputDirPath=$out" "$PSScriptRoot\VoxelStudio.iss"
    if ($LASTEXITCODE) { throw "ISCC failed with exit code $LASTEXITCODE" }
    Get-Item -LiteralPath "$out\VoxelStudio-Setup-1.2.0-x64.exe" | Select-Object FullName, Length
} finally {
    $dir = Get-Item -LiteralPath $stage
    if ($dir.Parent.FullName -eq $temp -and $dir.Name -match '^vhk-inno-[a-f0-9]{32}$' -and !$dir.LinkType) {
        Remove-Item -LiteralPath $dir.FullName -Recurse -Force
    }
}
