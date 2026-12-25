# dsh-local-llm llama.cpp runtime installer
#
# Downloads the official llama.cpp Windows release into the plugin runtime dir:
#   <DSH_HOME>\local-llm\llama.cpp\llama-server.exe (+ DLLs)
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\install-llama.ps1
#   powershell -ExecutionPolicy Bypass -File .\install-llama.ps1 -Cpu
#   powershell -ExecutionPolicy Bypass -File .\install-llama.ps1 -Release b13171
#   powershell -ExecutionPolicy Bypass -File .\install-llama.ps1 -Force
#
# The model files (*.gguf) are intentionally NOT downloaded here; put them under
# <DSH_HOME>\local-llm\models\ or register them through the plugin later.

[CmdletBinding()]
param(
  [string]$TargetDir = '',
  [string]$Release = '',
  [switch]$Cpu,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-Step([string]$text) { Write-Host "[llama.cpp] $text" -ForegroundColor Cyan }
function Write-Warn([string]$text) { Write-Host "[llama.cpp] WARN: $text" -ForegroundColor Yellow }

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
if (-not $TargetDir) { $TargetDir = Join-Path $dshHome 'local-llm\llama.cpp' }
$TargetDir = [IO.Path]::GetFullPath($TargetDir)

if (-not $Force -and (Test-Path (Join-Path $TargetDir 'llama-server.exe'))) {
  Write-Step "already installed: $TargetDir (use -Force to reinstall)"
  exit 0
}

function Get-Json([string]$url) {
  $headers = @{ 'User-Agent' = 'dsh-local-llm-installer'; 'Accept' = 'application/vnd.github+json' }
  return Invoke-RestMethod -Uri $url -Headers $headers -TimeoutSec 60
}

function Find-Release([string]$assetPattern) {
  if ($Release) {
    $rel = Get-Json "https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/$Release"
    $asset = $rel.assets | Where-Object { $_.name -like $assetPattern } | Select-Object -First 1
    if (-not $asset) { throw "release $Release has no asset matching $assetPattern" }
    return @{ Release = $rel; Asset = $asset }
  }
  # `releases/latest` can point at a nightly pointer with no binary assets; walk
  # recent releases until one actually ships the Windows archive we need.
  $releases = Get-Json 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=30'
  foreach ($rel in $releases) {
    $asset = $rel.assets | Where-Object { $_.name -like $assetPattern } | Select-Object -First 1
    if ($asset) { return @{ Release = $rel; Asset = $asset } }
  }
  throw "no recent llama.cpp release has an asset matching $assetPattern"
}

function Save-Url([string]$url, [string]$path) {
  if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
    & curl.exe -L --fail --retry 3 --retry-delay 2 --continue-at - --output $path $url
    if ($LASTEXITCODE -ne 0) { throw "curl failed ($LASTEXITCODE): $url" }
  } else {
    Invoke-WebRequest -Uri $url -OutFile $path -TimeoutSec 1800
  }
}

$wantCuda = -not $Cpu
if ($wantCuda) {
  $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if (-not $smi) {
    Write-Warn 'nvidia-smi not found; falling back to the CPU build'
    $wantCuda = $false
  } else {
    & nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>$null | ForEach-Object { Write-Step "GPU: $_" }
  }
}

$binaryPattern = if ($wantCuda) { 'llama-*-bin-win-cuda-12.4-x64.zip' } else { 'llama-*-bin-win-cpu-x64.zip' }
$picked = Find-Release $binaryPattern
$tag = $picked.Release.tag_name
Write-Step "release: $tag"
Write-Step "binary:  $($picked.Asset.name) ($([math]::Round($picked.Asset.size / 1MB, 0)) MB)"

$cudart = $null
if ($wantCuda) {
  $cudartPattern = 'cudart-llama-bin-win-cuda-12.4-x64.zip'
  $cudart = $picked.Release.assets | Where-Object { $_.name -like $cudartPattern } | Select-Object -First 1
  if (-not $cudart) { throw "release $tag has no $cudartPattern" }
  Write-Step "cudart:  $($cudart.name) ($([math]::Round($cudart.size / 1MB, 0)) MB)"
}

$tmpRoot = Join-Path $env:TEMP "dsh-local-llm-llama-$tag"
New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null
$binZip = Join-Path $tmpRoot 'llama.zip'
$binDir = Join-Path $tmpRoot 'bin'

Write-Step "downloading to $tmpRoot"
Save-Url $picked.Asset.browser_download_url $binZip
if (Test-Path $binDir) { Remove-Item $binDir -Recurse -Force }
Expand-Archive -LiteralPath $binZip -DestinationPath $binDir -Force

$server = Get-ChildItem $binDir -Recurse -Filter 'llama-server.exe' | Select-Object -First 1
if (-not $server) { throw "llama-server.exe not found inside $($picked.Asset.name)" }
$serverDir = $server.Directory.FullName

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
Get-ChildItem $serverDir -File | Copy-Item -Destination $TargetDir -Force
Write-Step "copied llama.cpp to $TargetDir"

if ($cudart) {
  $cuZip = Join-Path $tmpRoot 'cudart.zip'
  $cuDir = Join-Path $tmpRoot 'cudart'
  Save-Url $cudart.browser_download_url $cuZip
  if (Test-Path $cuDir) { Remove-Item $cuDir -Recurse -Force }
  Expand-Archive -LiteralPath $cuZip -DestinationPath $cuDir -Force
  Get-ChildItem $cuDir -Recurse -File | Copy-Item -Destination $TargetDir -Force
  Write-Step 'copied CUDA runtime DLLs'
}

$exe = Join-Path $TargetDir 'llama-server.exe'
if (-not (Test-Path $exe)) { throw "install incomplete: $exe is missing" }

$meta = [ordered]@{
  release = $tag
  asset = $picked.Asset.name
  cuda = $wantCuda
  installedAt = (Get-Date).ToUniversalTime().ToString('o')
  target = $TargetDir
}
$meta | ConvertTo-Json -Depth 3 | Set-Content -Path (Join-Path $TargetDir 'runtime.json') -Encoding utf8

Write-Step 'verifying llama-server.exe --version'
# llama-server writes its version banner to stderr; PowerShell 5 turns native
# stderr into a terminating NativeCommandError under ErrorActionPreference=Stop.
# Run it through cmd so the banner is ordinary stdout and the exit code is
# reported reliably.
$versionOutput = cmd.exe /c "`"$exe`" --version 2>&1"
$versionExit = $LASTEXITCODE
$versionOutput | ForEach-Object { Write-Host "  $_" }
if ($versionExit -ne 0) {
  Write-Warn "llama-server.exe --version exited $versionExit; the binary is present but may need a matching driver"
} else {
  Write-Step "installed: $exe"
}
Write-Step 'models are NOT downloaded; put *.gguf under <DSH_HOME>\local-llm\models\'
