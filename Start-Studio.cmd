@echo off
cd /d "%~dp0"
node tools/workbench.mjs --serve --open
if errorlevel 1 pause
