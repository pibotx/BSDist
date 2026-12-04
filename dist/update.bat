@echo off
setlocal
title Bloomshire Companion - 1-Click Updater
echo ============================================
echo   Bloomshire Companion - Extension Updater
echo ============================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$api = 'https://bloomshire-licensing.mlsmurfgaming04.workers.dev/api/version';" ^
  "Write-Host 'Checking latest release from' $api '...';" ^
  "$meta = Invoke-RestMethod -Uri $api -Method Get -TimeoutSec 15;" ^
  "if (-not $meta.downloadUrl) { Write-Host 'No downloadUrl configured on server yet.' -ForegroundColor Yellow; exit 1 };" ^
  "$zipPath = Join-Path $env:TEMP ('bloomshire-companion-' + $meta.latestVersion + '.zip');" ^
  "Write-Host ('Downloading v' + $meta.latestVersion + ' from ' + $meta.downloadUrl + ' ...');" ^
  "Invoke-WebRequest -Uri $meta.downloadUrl -OutFile $zipPath -UseBasicParsing;" ^
  "Write-Host 'Extracting files into' '%~dp0' '...';" ^
  "Expand-Archive -Path $zipPath -DestinationPath '%~dp0' -Force;" ^
  "Remove-Item -Force -ErrorAction SilentlyContinue $zipPath;" ^
  "Write-Host ('Updated to v' + $meta.latestVersion + '! Open chrome://extensions and click Reload.') -ForegroundColor Green;"

if errorlevel 1 (
  echo.
  echo Update failed. Check your internet connection or downloadUrl in Admin Portal.
  pause
  exit /b 1
)
echo.
pause
