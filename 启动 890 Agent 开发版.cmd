@echo off
setlocal
cd /d "%~dp0"
if exist "%LOCALAPPDATA%\890-Agent-Dev\toolchain\node_modules\node\bin\node.exe" set "PATH=%LOCALAPPDATA%\890-Agent-Dev\toolchain\node_modules\node\bin;%LOCALAPPDATA%\890-Agent-Dev\toolchain\node_modules\.bin;%PATH%"
set "T3CODE_DEV_INSTANCE=890-desktop"
set "T3CODE_TELEMETRY_ENABLED=false"
call pnpm.cmd run dev:desktop --home-dir "%LOCALAPPDATA%\890-Agent-Dev\runtime" --no-seed
if errorlevel 1 pause
