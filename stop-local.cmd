@echo off
setlocal
set "ROOT=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\stop-local.ps1"
if errorlevel 1 (
  echo.
  echo Stop script error. Press any key to exit.
  pause >nul
)
endlocal
