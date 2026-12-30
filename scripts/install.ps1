<#
.SYNOPSIS
  Install OpenPeach CLI (@openpeach/cli) via Bun on Windows.
.DESCRIPTION
  If Bun is not installed, installs Bun first from https://bun.sh/install.ps1,
  then installs @openpeach/cli globally via `bun add -g @openpeach/cli`.
#>
[CmdletBinding()]
param(
  [switch]$Check,
  [switch]$DryRun,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
$PackageName = '@openpeach/cli'

if ($Help) {
  Write-Host @"
Usage: install.ps1 [-Check] [-DryRun] [-Help]

Install OpenPeach CLI (@openpeach/cli) via Bun on Windows.
If Bun is not installed, it will be installed first from https://bun.sh.

Options:
  -Check     Detect platform and check whether Bun is installed without making changes
  -DryRun    Print commands that would be executed without making changes
  -Help      Show this help message
"@
  exit 0
}

$Arch = if ([Environment]::Is64BitOperatingSystem) {
  if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
} else {
  'x86'
}

function Find-BunBinary {
  $cmd = Get-Command bun -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  if ($env:BUN_INSTALL) {
    $customPath = Join-Path (Join-Path $env:BUN_INSTALL 'bin') 'bun.exe'
    if (Test-Path -LiteralPath $customPath) { return $customPath }
  }
  $defaultPath = Join-Path (Join-Path (Join-Path $env:USERPROFILE '.bun') 'bin') 'bun.exe'
  if (Test-Path -LiteralPath $defaultPath) { return $defaultPath }
  return $null
}

$BunBin = Find-BunBinary
Write-Host "Platform: windows/$Arch"
if ($BunBin) {
  Write-Host "Bun: found at $BunBin"
} else {
  Write-Host 'Bun: not found'
}

if ($Check) {
  if ($BunBin) {
    Write-Host "Ready to run: bun add -g $PackageName"
  } else {
    Write-Host 'Would install Bun via: irm bun.sh/install.ps1 | iex'
    Write-Host "Then run: bun add -g $PackageName"
  }
  exit 0
}

if ($DryRun) {
  if (-not $BunBin) {
    Write-Host '[dry-run] irm bun.sh/install.ps1 | iex'
  }
  Write-Host "[dry-run] bun add -g $PackageName"
  exit 0
}

if (-not $BunBin) {
  Write-Host 'Installing Bun...'
  Invoke-Expression (Invoke-RestMethod -Uri 'https://bun.sh/install.ps1')
  $BunInstall = if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $env:USERPROFILE '.bun' }
  $BunBinDir = Join-Path $BunInstall 'bin'
  if (($env:Path -split ';') -notcontains $BunBinDir) {
    $env:Path = "$BunBinDir;$env:Path"
  }
  $BunBin = Find-BunBinary
  if (-not $BunBin) {
    throw 'Bun installation completed but bun.exe was not found.'
  }
}

Write-Host "Installing $PackageName globally via Bun..."
& $BunBin add -g $PackageName
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
Write-Host 'Done. Run `openpeach --help` to get started.'
