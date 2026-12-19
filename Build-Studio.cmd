@echo off
setlocal
cd /d "%~dp0"
if not exist out mkdir out
rustc --edition 2021 -O -C strip=symbols desktop\main.rs -o out\VoxelStudio.exe
exit /b %errorlevel%
