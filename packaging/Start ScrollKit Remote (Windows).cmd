@echo off
rem Double-click to start the ScrollKit phone remote. It prepares Node.js the first time if needed.
setlocal
set "SCRIPT=%~dp0remote\start-remote.ps1"
if not exist "%SCRIPT%" (
  echo ScrollKit: remote\start-remote.ps1 is missing. Extract the whole ScrollKit.zip first.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -Folder "%~dp0." %*
if errorlevel 1 pause
