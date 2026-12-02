@echo off
rem Restarts the background recorder, e.g. after updating the app files by hand (asks for admin).
rem Changes no settings; to set up start at boot, use start-at-boot.bat.
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-recorder.ps1"
echo.
pause
