@echo off
setlocal
cd /d "%~dp0"
title Gaslight Visuals - Synesthesia test
call Build.cmd
if errorlevel 1 goto end
"%~dp0GaslightVisuals.exe" playlist-test
:end
pause
