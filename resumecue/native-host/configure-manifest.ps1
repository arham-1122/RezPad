# Configures Chrome Native Messaging Host manifest path inside $INSTDIR during NSIS install.
# Expects REFLOW_INSTDIR set via Kernel32::SetEnvironmentVariable to avoid cmd/argv quoting hazards.

$ErrorActionPreference = 'Stop'

$instDir = $env:REFLOW_INSTDIR
if ([string]::IsNullOrWhiteSpace($instDir)) {
  [Console]::Error.WriteLine('REFLOW_INSTDIR environment variable is empty or unset.')
  exit 10
}

try {
  $normalizedInst = [System.IO.Path]::GetFullPath($instDir)
  $rootPath = [System.IO.Path]::GetPathRoot($normalizedInst)
  if ($normalizedInst.Length -gt $rootPath.Length) {
    $normalizedInst = $normalizedInst.TrimEnd('\', '/')
  }

  $sep = [System.IO.Path]::DirectorySeparatorChar
  $instPrefix = if ($normalizedInst.EndsWith($sep)) { $normalizedInst } else { $normalizedInst + $sep }

  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $normalizedInst 'resources\native-host\com.resumecue.native_host.json'))
  $exePath = [System.IO.Path]::GetFullPath((Join-Path $normalizedInst 'resources\native-host\resumecue-host.exe'))

  if (-not $manifestPath.StartsWith($instPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    [Console]::Error.WriteLine("Resolved manifest path escapes INSTDIR: $manifestPath")
    exit 11
  }
  if (-not $exePath.StartsWith($instPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    [Console]::Error.WriteLine("Resolved host executable path escapes INSTDIR: $exePath")
    exit 12
  }
  if (-not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
    [Console]::Error.WriteLine("Native host executable not found at: $exePath")
    exit 13
  }
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    [Console]::Error.WriteLine("Native host manifest not found at: $manifestPath")
    exit 14
  }

  $rawText = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8)
  if ($rawText.Length -gt 0 -and $rawText[0] -eq [char]0xFEFF) {
    $rawText = $rawText.Substring(1)
  }

  $manifest = $rawText | ConvertFrom-Json
  if (
    -not $manifest -or
    $manifest.name -ne 'com.resumecue.native_host' -or
    $manifest.type -ne 'stdio' -or
    -not $manifest.allowed_origins -or
    $manifest.allowed_origins.Count -lt 1
  ) {
    [Console]::Error.WriteLine('Existing manifest structure is invalid or missing required fields.')
    exit 15
  }

  $manifest.path = $exePath

  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $outJson = $manifest | ConvertTo-Json -Depth 4
  [System.IO.File]::WriteAllText($manifestPath, $outJson, $utf8NoBom)

  $writtenBytes = [System.IO.File]::ReadAllBytes($manifestPath)
  if ($writtenBytes.Length -ge 3 -and $writtenBytes[0] -eq 0xEF -and $writtenBytes[1] -eq 0xBB -and $writtenBytes[2] -eq 0xBF) {
    [Console]::Error.WriteLine('Verification failed: UTF-8 BOM detected in written manifest.')
    exit 16
  }

  $verifyText = [System.IO.File]::ReadAllText($manifestPath, $utf8NoBom)
  $verified = $verifyText | ConvertFrom-Json
  if (-not $verified -or $verified.path -ne $exePath -or $verified.name -ne 'com.resumecue.native_host') {
    [Console]::Error.WriteLine('Verification failed: written manifest content mismatch.')
    exit 17
  }

  Write-Output "Configured Chrome Native Messaging manifest: $manifestPath -> $exePath"
  exit 0
} catch {
  [Console]::Error.WriteLine("Unexpected manifest configuration failure: $($_.Exception.Message)")
  exit 18
}

