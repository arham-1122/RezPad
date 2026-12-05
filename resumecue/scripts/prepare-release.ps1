# RezPad v1.0.0 — Release Verification & Checksum Generator
# Verifies packaged release artifacts, checks Windows Authenticode signing status,
# and writes dist/SHA256SUMS.txt without embedding or faking signing certificates.

param(
  [string]$DistDir = '',
  [string]$OutputChecksumFile = 'SHA256SUMS.txt',
  [switch]$RequireSigned
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$appRoot = Split-Path -Parent $scriptDir
$distDir = if (-not [string]::IsNullOrWhiteSpace($DistDir)) { [System.IO.Path]::GetFullPath($DistDir) } else { Join-Path $appRoot 'release-output' }

if (-not (Test-Path $distDir)) {
  Write-Error "Release output directory does not exist at $distDir. Run 'npm run build:win' or pass -DistDir."
  exit 1
}

# Report non-secret code-signing environment readiness
$signingEnvConfigured = (-not [string]::IsNullOrWhiteSpace($env:CSC_LINK)) -or (-not [string]::IsNullOrWhiteSpace($env:WIN_CSC_LINK))
$activeCertPath = if (-not [string]::IsNullOrWhiteSpace($env:WIN_CSC_LINK)) { $env:WIN_CSC_LINK } else { $env:CSC_LINK }
if ($signingEnvConfigured) {
  $certFileExists = Test-Path -LiteralPath $activeCertPath
  Write-Output "SIGNING_ENV_CONFIGURED=True (CertPathExists=$certFileExists)"
} else {
  Write-Output "SIGNING_ENV_CONFIGURED=False"
}

$installer = Get-ChildItem -Path $distDir -Filter 'RezPad-*-setup.exe' | Select-Object -First 1
if (-not $installer) {
  Write-Error "No RezPad-*-setup.exe installer found in $distDir."
  exit 1
}

$unpackedExe = Join-Path $distDir 'win-unpacked\resumecue.exe'
$hostExe = Join-Path $distDir 'win-unpacked\resources\native-host\resumecue-host.exe'
$hostManifest = Join-Path $distDir 'win-unpacked\resources\native-host\com.resumecue.native_host.json'
$manifestScript = Join-Path $distDir 'win-unpacked\resources\native-host\configure-manifest.ps1'
$extManifest = Join-Path $distDir 'win-unpacked\resources\extensions\chrome\manifest.json'
$extBg = Join-Path $distDir 'win-unpacked\resources\extensions\chrome\background.js'

$requiredPaths = @($installer.FullName, $unpackedExe, $hostExe, $hostManifest, $manifestScript, $extManifest, $extBg)
foreach ($p in $requiredPaths) {
  if (-not (Test-Path $p)) {
    Write-Error "Required release artifact missing: $p"
    exit 2
  }
}

$sigTargets = @($installer.FullName, $unpackedExe, $hostExe)
$hasUnsigned = $false
foreach ($target in $sigTargets) {
  $sig = Get-AuthenticodeSignature -LiteralPath $target
  $subjectInfo = if ($sig.SignerCertificate) { " Subject=$($sig.SignerCertificate.Subject)" } else { '' }
  Write-Output "SIGNATURE $([System.IO.Path]::GetFileName($target)): $($sig.Status) ($($sig.StatusMessage))$subjectInfo"
  if ($sig.Status -ne 'Valid') {
    $hasUnsigned = $true
  }
}

$checksumLines = @()
foreach ($target in @($installer.FullName, $unpackedExe, $hostExe, $manifestScript, $hostManifest, $extManifest, $extBg)) {
  $hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
  $rel = $target.Substring($distDir.Length + 1).Replace('\', '/')
  $checksumLines += "$hash  $rel"
}

$safeFileName = [System.IO.Path]::GetFileName($OutputChecksumFile)
if ([string]::IsNullOrWhiteSpace($safeFileName)) {
  $safeFileName = 'SHA256SUMS.txt'
}
$checksumsPath = Join-Path $distDir $safeFileName
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
[System.IO.File]::WriteAllLines($checksumsPath, $checksumLines, $utf8NoBom)

Write-Output "CHECKSUMS_WRITTEN=$checksumsPath"
Write-Output "RELEASE_SIGNING_STATUS=$(if ($hasUnsigned) { 'UNSIGNED' } else { 'SIGNED' })"

if ($RequireSigned -and $hasUnsigned) {
  Write-Error "RequireSigned was specified, but one or more release binaries are not Authenticode signed."
  exit 3
}

