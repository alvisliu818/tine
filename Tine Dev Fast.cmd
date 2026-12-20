@echo off
setlocal EnableExtensions
title Tine Dev - tauri dev
for %%I in ("%~dp0.") do set "TINE_DIR=%%~fI"
set "TAURI_CMD=%TINE_DIR%\node_modules\.bin\tauri.cmd"
set "VITE_PORT=5181"

if not exist "%TINE_DIR%\package.json" (
  echo Tine fork source not found:
  echo   %TINE_DIR%
  echo Place the Tine fork at E:\HOME\Code\tine first.
  pause
  exit /b 1
)

if not exist "%TAURI_CMD%" (
  echo Tauri CLI not found:
  echo   %TAURI_CMD%
  echo Run "pnpm install --frozen-lockfile" once in this source tree.
  pause
  exit /b 1
)

where node >nul 2>nul || (
  echo Node.js was not found in PATH. Tine needs Node.js 22.13 or newer.
  pause
  exit /b 1
)

if /i "%~1"=="--check" (
  echo Tine source: %TINE_DIR%
  echo Tauri CLI: %TAURI_CMD%
  call "%TAURI_CMD%" --version
  where node
  node -p "process.versions.node"
  powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort %VITE_PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { 'Port %VITE_PORT%: in use' } else { 'Port %VITE_PORT%: free' }"
  exit /b 0
)

cd /d "%TINE_DIR%" || (
  echo Could not enter:
  echo   %TINE_DIR%
  pause
  exit /b 1
)

echo Stopping a stale Vite from this tree...
powershell -NoProfile -Command "$root = '%TINE_DIR%'; $c = Get-NetTCPConnection -LocalPort %VITE_PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { foreach ($x in $c) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $x.OwningProcess) -ErrorAction SilentlyContinue; if ($p -and $p.CommandLine -like ('*' + $root + '\node_modules*vite*')) { Stop-Process -Id $x.OwningProcess -Force; Write-Host 'Freed port %VITE_PORT% from a stale vite.' } } }"

echo Starting tauri dev: Vite on port %VITE_PORT%, Rust debug build, file watching.
echo The first run and any Rust change recompile; close Tine or press Ctrl+C to stop.
echo.

call "%TAURI_CMD%" dev --config src-tauri\tauri.dev.conf.json
set "TINE_EXIT=%errorlevel%"

if not "%TINE_EXIT%"=="0" (
  echo.
  echo tauri dev exited, code %TINE_EXIT%.
  pause
)
exit /b %TINE_EXIT%
