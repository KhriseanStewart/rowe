# Installs the latest Rowe release on Windows.
#   irm https://raw.githubusercontent.com/KhriseanStewart/rowe/main/scripts/install.ps1 | iex
# Pin a version with $env:ROWE_VERSION = '1.2.0'.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$repo = 'KhriseanStewart/rowe'
$version = $env:ROWE_VERSION
if (-not $version) {
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers @{ 'User-Agent' = 'rowe-installer' }
  $version = $release.tag_name
}
$version = $version.TrimStart('v')
if (-not $version) { throw 'Could not find the latest Rowe release.' }

$file = "rowe-$version-setup.exe"
$url = "https://github.com/$repo/releases/download/v$version/$file"
$dest = Join-Path $env:TEMP $file

Write-Host "Downloading Rowe $version..."
Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing

Write-Host 'Running the installer...'
$process = Start-Process -FilePath $dest -Wait -PassThru
Remove-Item $dest -ErrorAction SilentlyContinue
if ($process.ExitCode -ne 0) { throw "The installer exited with code $($process.ExitCode)." }
Write-Host "Installed Rowe $version."
