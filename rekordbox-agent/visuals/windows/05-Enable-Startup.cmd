@echo off
setlocal
cd /d "%~dp0" || exit /b 1
title Gaslight Visuals - Sign-in setup
if not exist GaslightVisuals.exe (
    call Build.cmd
    if errorlevel 1 goto end
)
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /target:exe /platform:x64 /r:Microsoft.CSharp.dll /out:GaslightStart.exe BoothStart.cs Setup.cs Osc.cs BoothLan.cs
if errorlevel 1 goto end
GaslightStart.exe install
if errorlevel 1 goto end
echo Setup complete. Open Gaslight Visuals from the Startup folder to test.
:end
pause
