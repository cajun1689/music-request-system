@echo off
setlocal
cd /d "%~dp0"
title Gaslight Visuals - live
call Build.cmd
if errorlevel 1 goto end
"%~dp0GaslightVisuals.exe" live
:end
pause
