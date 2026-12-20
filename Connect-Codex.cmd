@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not exist "voxel.config.json" goto failed
set "RUNTIME=node"
if exist "%CD%\out\node.exe" set "RUNTIME=%CD%\out\node.exe"
"%RUNTIME%" tools\voxel_mcp.mjs --help >nul || goto failed
echo Registering VoxelHelper in Codex for "%CD%"
for %%I in (codex.cmd) do set "CLI=%%~$PATH:I"
if not defined CLI for %%I in (codex.exe) do set "CLI=%%~$PATH:I"
if not defined CLI goto npm
call "%CLI%" mcp add VoxelHelper -- "%RUNTIME%" "%CD%\tools\voxel_mcp.mjs" --project "%CD%"
goto result
:npm
call npx.cmd @openai/codex mcp add VoxelHelper -- "%RUNTIME%" "%CD%\tools\voxel_mcp.mjs" --project "%CD%"
:result
if errorlevel 1 goto failed
echo Start a new Codex session and check /mcp.
if not defined VHK_NONINTERACTIVE pause
exit /b 0
:failed
echo Could not register VoxelHelper. Check Node.js 20+, Codex CLI and the project folder.
if not defined VHK_NONINTERACTIVE pause
exit /b 1
