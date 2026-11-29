# RezPad Chrome Native Messaging Host Installer for Windows
# Registers the host manifest in HKCU for Google Chrome

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = (Resolve-Path "$scriptDir\..\..").Path

# Resolve native host directory across dev repo and packaged layouts
$candidateDirs = @(
    (Join-Path $projectRoot "resumecue\native-host"),
    (Join-Path $projectRoot "native-host"),
    (Join-Path $scriptDir "..\..\native-host")
)

$hostDir = $null
foreach ($candidate in $candidateDirs) {
    if (Test-Path $candidate) {
        $hostDir = [System.IO.Path]::GetFullPath($candidate)
        break
    }
}

if (-not $hostDir) {
    Write-Error "Native host directory could not be located. Checked: $($candidateDirs -join ', ')"
    exit 1
}

$hostExe = [System.IO.Path]::GetFullPath((Join-Path $hostDir "resumecue-host.exe"))
$manifestFile = [System.IO.Path]::GetFullPath((Join-Path $hostDir "com.resumecue.native_host.json"))

Write-Host "RezPad: Registering Chrome Native Messaging Host..." -ForegroundColor Cyan

# 1. Compile host executable if not present
if (-not (Test-Path $hostExe)) {
    $source = Join-Path $hostDir "Program.cs"
    if (Test-Path $source) {
        Write-Host "Compiling native host executable..." -ForegroundColor Yellow
        $csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
        if (-not (Test-Path $csc)) {
            Write-Error "C# compiler not found at: $csc"
            exit 1
        }
        & $csc /target:exe /out:"$hostExe" "$source"
        if ($LASTEXITCODE -ne 0) {
            Write-Error "Failed to compile resumecue-host.exe"
            exit 1
        }
    } else {
        Write-Error "Native host executable not found at: $hostExe"
        exit 1
    }
}

if (-not (Test-Path $hostExe)) {
    Write-Error "Verified executable path does not exist on disk: $hostExe"
    exit 1
}

# 2. Generate host manifest with verified absolute path and convert to JSON
$manifestObj = [ordered]@{
    name            = "com.resumecue.native_host"
    description     = "ResumeCue Native Messaging Host for Chrome"
    path            = $hostExe
    type            = "stdio"
    allowed_origins = @(
        "chrome-extension://mckmebgbfmfijinodnhamikhjcmgogdf/"
    )
}

$manifestContent = $manifestObj | ConvertTo-Json

# Write manifest strictly as UTF-8 without BOM
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
[System.IO.File]::WriteAllText($manifestFile, $manifestContent, $utf8NoBom)
Write-Host "Created manifest (UTF-8 without BOM): $manifestFile" -ForegroundColor Green

# 3. Register in Windows HKCU Registry for Google Chrome using absolute manifest path
$regPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host"
if (-not (Test-Path $regPath)) {
    New-Item -Path $regPath -Force | Out-Null
}

Set-ItemProperty -Path $regPath -Name "(Default)" -Value $manifestFile
Write-Host "Successfully registered in registry at: $regPath" -ForegroundColor Green
Write-Host "Target Manifest: $manifestFile" -ForegroundColor Gray
Write-Host "Target Executable: $hostExe" -ForegroundColor Gray
Write-Host "`nInstallation complete! You can now load the Chrome Extension from 'extensions/chrome'." -ForegroundColor Cyan
