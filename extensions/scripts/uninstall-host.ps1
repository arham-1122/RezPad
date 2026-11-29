# RezPad Chrome Native Messaging Host Uninstaller for Windows
# Removes the host manifest from HKCU for Google Chrome

$ErrorActionPreference = "SilentlyContinue"

Write-Host "RezPad: Unregistering Chrome Native Messaging Host..." -ForegroundColor Cyan

$regPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host"

if (Test-Path $regPath) {
    Remove-Item -Path $regPath -Force -Recurse
    Write-Host "Removed registry key: $regPath" -ForegroundColor Green
} else {
    Write-Host "Registry key does not exist: $regPath" -ForegroundColor Yellow
}

Write-Host "`nUninstallation complete! RezPad Companion Chrome extension will no longer connect to the native host." -ForegroundColor Cyan

