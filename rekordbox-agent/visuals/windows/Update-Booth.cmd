@echo off
setlocal
cd /d "%~dp0" || exit /b 1
title Gaslight Visuals - Receiver update
set "mode=apply"
if /i "%~1"=="check" set "mode=check"
if not "%~1"=="" if /i not "%~1"=="check" exit /b 1
set "compiler=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%compiler%" (
  echo The 64-bit .NET Framework compiler is unavailable.
  pause
  exit /b 1
)
set "work=%TEMP%\GaslightBuild-%RANDOM%-%RANDOM%"
mkdir "%work%" || exit /b 1
set "result=1"
call Build.cmd "%work%\GaslightVisuals.exe"
if errorlevel 1 goto finish
"%compiler%" /nologo /optimize+ /target:exe /platform:x64 /r:Microsoft.CSharp.dll /out:"%work%\GaslightStart.exe" BoothStart.cs Setup.cs Osc.cs BoothLan.cs
if errorlevel 1 goto finish
"%compiler%" /nologo /optimize+ /target:exe /platform:x64 /r:Microsoft.CSharp.dll /define:BOOTH_UPDATE /out:"%work%\BoothUpdate.exe" BoothStart.cs Setup.cs Osc.cs BoothLan.cs
if errorlevel 1 goto finish
"%work%\BoothUpdate.exe" %mode%
set "result=%errorlevel%"
:finish
for %%F in (GaslightVisuals.exe GaslightStart.exe BoothUpdate.exe) do if exist "%work%\%%F" del /q "%work%\%%F"
rmdir "%work%"
if not "%result%"=="0" echo Check the message above before retrying.
pause
exit /b %result%
