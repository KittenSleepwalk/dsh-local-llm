# dsh-local-llm installer
# - prepares the runtime (llama.cpp + GGUF) under $DSH_HOME/local-llm
# - installs the skill file under $DSH_HOME/skills/dsh-local-llm
# - installs the plugin with the official command: dsh plugin --profile <name> add <path>
# - prepares a rollback copy of the profile config before touching it
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -SkipRuntime

[CmdletBinding()]
param(
  [string]$ProfileName = 'desktop',
  [string]$SourceDir = '',
  [string]$RuntimeSource = '',
  [string]$LlamaRelease = '',
  [switch]$Cpu,
  [switch]$SkipRuntime
)

$ErrorActionPreference = 'Stop'
if (-not $SourceDir) { $SourceDir = $PSScriptRoot }
if (-not $SourceDir) { $SourceDir = (Get-Location).Path }

function Write-Step([string]$text) { Write-Host "[dsh-local-llm] $text" -ForegroundColor Cyan }
function Write-Warn([string]$text) { Write-Host "[dsh-local-llm] WARN: $text" -ForegroundColor Yellow }
function Write-Fail([string]$text) { Write-Host "[dsh-local-llm] ERROR: $text" -ForegroundColor Red }

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profileDir = Join-Path $dshHome "profiles\$ProfileName"
$runtimeDir = Join-Path $dshHome 'local-llm'
$modelDir = Join-Path $runtimeDir 'models'
$llamaDir = Join-Path $runtimeDir 'llama.cpp'
$backupRoot = Join-Path $runtimeDir 'backup'

if (-not (Test-Path $profileDir)) {
  Write-Fail "profile not found: $profileDir"
  exit 1
}

# 1) locate dsh
$dshCmd = Join-Path $env:LOCALAPPDATA 'deepseek-harness\bin\dsh.cmd'
if (-not (Test-Path $dshCmd)) {
  $found = Get-Command dsh -ErrorAction SilentlyContinue
  if ($found) { $dshCmd = $found.Source } else {
    Write-Fail 'dsh command not found (expected %LOCALAPPDATA%\deepseek-harness\bin\dsh.cmd)'
    exit 1
  }
}
Write-Step "dsh: $dshCmd"

# 2) rollback copy of the profile config BEFORE any change
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $backupRoot $stamp
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
Copy-Item (Join-Path $profileDir 'package.json') (Join-Path $backupDir 'package.json') -Force
foreach ($name in @('cordis.patch.yml', 'cordis.yml', 'pnpm-lock.yaml')) {
  $file = Join-Path $profileDir $name
  if (Test-Path $file) { Copy-Item $file (Join-Path $backupDir $name) -Force }
}
Write-Step "rollback copy: $backupDir"

# 3) runtime: llama.cpp + models
New-Item -ItemType Directory -Force -Path $llamaDir, $modelDir | Out-Null
if (-not $SkipRuntime) {
  if (-not $RuntimeSource) {
    # No sibling `backend` any more: download the official llama.cpp Windows build.
    $RuntimeSource = Join-Path (Split-Path $SourceDir -Parent) 'backend'
  }
  if (Test-Path $RuntimeSource) {
    $srcLlama = Join-Path $RuntimeSource 'llama.cpp'
    $srcModels = Join-Path $RuntimeSource 'models'
    if (Test-Path $srcLlama) {
      Write-Step 'copying llama.cpp runtime from RuntimeSource'
      Copy-Item (Join-Path $srcLlama '*') $llamaDir -Recurse -Force
    }
    if (Test-Path $srcModels) {
      Write-Step 'copying GGUF models from RuntimeSource'
      Copy-Item (Join-Path $srcModels '*.gguf') $modelDir -Force
    }
  } else {
    $llamaInstaller = Join-Path $SourceDir 'install-llama.ps1'
    if (Test-Path $llamaInstaller) {
      Write-Step 'no RuntimeSource; downloading llama.cpp from GitHub releases'
      $installerArgs = @('-ExecutionPolicy', 'Bypass', '-File', $llamaInstaller, '-TargetDir', $llamaDir)
      if ($LlamaRelease) { $installerArgs += @('-Release', $LlamaRelease) }
      if ($Cpu) { $installerArgs += '-Cpu' }
      & powershell @installerArgs
      if ($LASTEXITCODE -ne 0) {
        Write-Warn "llama.cpp installer exited $LASTEXITCODE; plugin install continues without a runtime"
      }
    } else {
      Write-Warn "install-llama.ps1 not found; put llama-server.exe under $llamaDir manually"
    }
  }
}
if (-not (Test-Path (Join-Path $llamaDir 'llama-server.exe'))) {
  Write-Warn "llama-server.exe is missing under $llamaDir"
}
$gguf = Get-ChildItem $modelDir -Filter *.gguf -ErrorAction SilentlyContinue
if (-not $gguf -or $gguf.Count -eq 0) {
  Write-Warn "no .gguf under $modelDir; the model will not load until you put them here"
}

# 4) skill file (redundant with the runtime registration inside the plugin)
$skillDir = Join-Path $dshHome 'skills\dsh-local-llm'
New-Item -ItemType Directory -Force -Path $skillDir | Out-Null
if (Test-Path (Join-Path $SourceDir 'SKILL.md')) {
  Copy-Item (Join-Path $SourceDir 'SKILL.md') (Join-Path $skillDir 'SKILL.md') -Force
  Write-Step "skill: $(Join-Path $skillDir 'SKILL.md')"
}

# 5) OFFICIAL INSTALL COMMAND
Write-Step "running: dsh plugin --profile $ProfileName add `"$SourceDir`""
& $dshCmd plugin --profile $ProfileName add $SourceDir
if ($LASTEXITCODE -ne 0) {
  Write-Fail "dsh plugin add failed with exit code $LASTEXITCODE"
  exit $LASTEXITCODE
}

# 6) make sure the profile loads the bundle (patch layers come from dsh.profile.bundles)
$pkgPath = Join-Path $profileDir 'package.json'
$bundleCheck = & node -e "const fs=require('fs');const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,'utf8'));const b=(j.dsh&&j.dsh.profile&&j.dsh.profile.bundles)||[];process.stdout.write(b.includes('dsh-local-llm')?'yes':'no')" $pkgPath
if ($bundleCheck -ne 'yes') {
  & node -e "const fs=require('fs');const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,'utf8'));j.dsh=j.dsh||{};j.dsh.profile=j.dsh.profile||{};j.dsh.profile.bundles=j.dsh.profile.bundles||[];if(!j.dsh.profile.bundles.includes('dsh-local-llm'))j.dsh.profile.bundles.push('dsh-local-llm');fs.writeFileSync(p,JSON.stringify(j,null,2)+'\n')" $pkgPath
  Write-Step 'added dsh-local-llm to dsh.profile.bundles'
}

# 7) patch layer: make the local model the default for new sessions (only if not already set)
$patchPath = Join-Path $profileDir 'cordis.patch.yml'
$patchText = if (Test-Path $patchPath) { Get-Content $patchPath -Raw } else { '[]' }
if ($patchText -notmatch 'agent-default-model') {
  Write-Warn 'profile patch does not override agent-default-model; select provider "local" manually in the model picker, or add:'
  Write-Warn '  - id: agent-default-model'
  Write-Warn '    config: { provider: local, model: spark-4b-q5km }'
}

# 7.5) small-model context: compact earlier than the 0.8 default so a 32k slot
#      (64k total / 2 slots) never overflows before the summarizer runs.
if ($patchText -notmatch 'compaction-basic') {
  $compaction = @'
- id: compaction-basic
  config:
    thresholdRatio: 0.72
    retainRatio: 0.16
'@
  if ($patchText.Trim() -eq '[]' -or $patchText.Trim() -eq '') {
    Set-Content -Path $patchPath -Value $compaction -Encoding utf8
  } else {
    Add-Content -Path $patchPath -Value $compaction -Encoding utf8
  }
  Write-Step 'tuned compaction-basic for the local model (threshold 0.72, retain 0.16)'
}

Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host ' dsh-local-llm installed' -ForegroundColor Green
Write-Host '============================================================' -ForegroundColor Green
Write-Host " restart DSH, then pick provider 'local' in the model list."
Write-Host " broker:  http://127.0.0.1:18923/health"
Write-Host " runtime: $runtimeDir"
Write-Host " logs:    $(Join-Path $runtimeDir 'logs\llama-server.log')"
Write-Host ''
Write-Host ' ROLLBACK (run before uninstalling if anything goes wrong):' -ForegroundColor Yellow
Write-Host "   $PSScriptRoot\uninstall.cmd" -ForegroundColor Yellow
Write-Host "   config backup: $backupDir" -ForegroundColor Yellow
Write-Host ''
