@echo off
rem Double-click to install ScrollKit: copies the extension and the phone remote to your user folder,
rem then opens a short guide in Chrome.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\install-windows.ps1"
if errorlevel 1 (
  pause
  exit /b 1
)
