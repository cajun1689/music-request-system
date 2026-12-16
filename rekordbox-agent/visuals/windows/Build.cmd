@echo off
setlocal
cd /d "%~dp0"
set "compiler=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%compiler%" set "compiler=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%compiler%" (
  echo Windows .NET Framework compiler unavailable. Keep the current show running.
  exit /b 1
)
set "out=%~dp0GaslightVisuals.exe"
if not "%~1"=="" set "out=%~f1"
"%compiler%" /nologo /optimize+ /target:exe /platform:anycpu /out:"%out%" Show.cs Setup.cs Director.cs Inputs.cs Osc.cs Mic.cs BoothLan.cs
if errorlevel 1 (
  echo Build failed. Close an existing receiver before starting a new one.
  exit /b 1
)
exit /b 0
