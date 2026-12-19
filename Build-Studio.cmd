@echo off
setlocal
cd /d "%~dp0"
if not exist out mkdir out
windres --include-dir desktop --input desktop\studio.rc --output-format=coff --output out\studio-res.o
if errorlevel 1 exit /b 1
rustc --edition 2021 -O -C strip=symbols -C link-arg=out\studio-res.o desktop\main.rs -o out\VoxelStudio.exe
exit /b %errorlevel%
