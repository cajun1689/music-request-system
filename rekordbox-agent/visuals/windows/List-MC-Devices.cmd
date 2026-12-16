@echo off
setlocal
cd /d "%~dp0"
title Gaslight Visuals - devices
call Build.cmd
if errorlevel 1 goto end
"%~dp0GaslightVisuals.exe" devices
:end
pause
