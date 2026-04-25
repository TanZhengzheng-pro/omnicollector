@echo off
setlocal
set "ROOT=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\start-local.ps1"
if errorlevel 1 (
  echo.
  echo Start failed. Press any key to exit.
  pause >nul
)
endlocal
