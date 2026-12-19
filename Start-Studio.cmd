@echo off
cd /d "%~dp0"
if not exist "out\VoxelStudio.exe" call Build-Studio.cmd
if not exist "out\VoxelStudio.exe" (
  pause
  exit /b 1
)
start "" "%~dp0out\VoxelStudio.exe"
