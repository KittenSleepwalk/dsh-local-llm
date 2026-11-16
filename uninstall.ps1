# dsh-local-llm uninstaller / rollback
# - removes the plugin with the official command (dsh plugin --profile <name> remove dsh-local-llm)
# - drops the bundle entry and the skill file
# - keeps $DSH_HOME/local-llm (models, llama.cpp, logs, config) unless -PurgeRuntime is passed
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
#   powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -ProfileName desktop -PurgeRuntime

[CmdletBinding()]
param(
  [string]$ProfileName = 'desktop',
  [switch]$PurgeRuntime
)

$ErrorActionPreference = 'Stop'
function Write-Step([string]$text) { Write-Host "[dsh-local-llm] $text" -ForegroundColor Cyan }
function Write-Warn([string]$text) { Write-Host "[dsh-local-llm] WARN: $text" -ForegroundColor Yellow }

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profileDir = Join-Path $dshHome "profiles\$ProfileName"
$runtimeDir = Join-Path $dshHome 'local-llm'

$dshCmd = Join-Path $env:LOCALAPPDATA 'deepseek-harness\bin\dsh.cmd'
if (-not (Test-Path $dshCmd)) {
  $found = Get-Command dsh -ErrorAction SilentlyContinue
  if ($found) { $dshCmd = $found.Source } else { Write-Warn 'dsh not found; skipping the official remove step' }
}

# 1) stop any running llama-server started by this plugin (only when its own log dir exists)
$stopScript = Join-Path $PSScriptRoot 'tools\stop-llama.ps1'
if (Test-Path $stopScript) { & $stopScript | Out-Null }

# 2) official remove
if ($dshCmd -and (Test-Path $dshCmd)) {
  Write-Step "running: dsh plugin --profile $ProfileName remove dsh-local-llm"
  & $dshCmd plugin --profile $ProfileName remove dsh-local-llm
}

# 3) drop the bundle entry so the profile boots cleanly
$pkgPath = Join-Path $profileDir 'package.json'
if (Test-Path $pkgPath) {
  & node -e "const fs=require('fs');const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,'utf8'));const b=(j.dsh&&j.dsh.profile&&j.dsh.profile.bundles)||[];const i=b.indexOf('dsh-local-llm');if(i>=0)b.splice(i,1);if(j.dependencies)delete j.dependencies['dsh-local-llm'];fs.writeFileSync(p,JSON.stringify(j,null,2)+'\n')" $pkgPath
  Write-Step 'removed dsh-local-llm from package.json (dependency + dsh.profile.bundles)'
}

# 4) skill file
$skillDir = Join-Path $dshHome 'skills\dsh-local-llm'
if (Test-Path $skillDir) {
  Remove-Item $skillDir -Recurse -Force
  Write-Step "removed $skillDir"
}

# 5) optional runtime purge
if ($PurgeRuntime -and (Test-Path $runtimeDir)) {
  Write-Step "purging $runtimeDir (models + llama.cpp + logs + config)"
  Remove-Item $runtimeDir -Recurse -Force
}

Write-Host ''
Write-Host 'dsh-local-llm uninstalled. Restart DSH to drop the local provider from the model list.' -ForegroundColor Green
if (-not $PurgeRuntime) {
  Write-Host "runtime kept at: $runtimeDir"
  Write-Host "config backups:  $(Join-Path $runtimeDir 'backup')"
}
