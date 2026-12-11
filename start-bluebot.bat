@echo off
setlocal EnableExtensions
chcp 65001 >nul
title BlueBot Service
color 0B

set "ROOT=%~dp0"
set "PORT=3090"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\show-banner.ps1" -Port %PORT%

if not exist "%ROOT%runtime\lan-firewall.ok" (
    echo [BlueBot] First LAN start: requesting firewall permission...
    powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\ensure-lan-firewall.ps1" -Port %PORT%
    echo.
)

:run
REM Fresh watcher per run: print the highlighted URL and open the Edge app window.
start "" /b powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%ROOT%scripts\watch-ui.ps1" -Port %PORT%
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\start-bluebot.ps1" -Port %PORT%
set "RC=%ERRORLEVEL%"

if "%RC%"=="42" (
    echo.
    echo [BlueBot] Quick config requested a restart ^(exit 42^), relaunching...
    timeout /t 1 /nobreak >nul
    goto run
)

echo.
echo [BlueBot] Service stopped ^(exit code: %RC%^).
if not "%RC%"=="0" pause
endlocal
exit /b %RC%
