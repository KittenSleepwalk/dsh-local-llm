# Stop every llama-server.exe that was started from $DSH_HOME\local-llm (this plugin's runtime).
# Other llama.cpp processes (LM Studio etc.) are left alone.

[CmdletBinding()]
param()

$ErrorActionPreference = 'SilentlyContinue'

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$runtimeDir = (Join-Path $dshHome 'local-llm').ToLowerInvariant()

$killed = 0
Get-CimInstance Win32_Process -Filter "Name = 'llama-server.exe'" | ForEach-Object {
  $cmd = ($_.CommandLine | Out-String).ToLowerInvariant()
  if ($cmd.Contains($runtimeDir)) {
    Write-Host "[dsh-local-llm] stopping llama-server pid $($_.ProcessId)"
    Stop-Process -Id $_.ProcessId -Force
    $killed++
  }
}

if ($killed -eq 0) { Write-Host '[dsh-local-llm] no running llama-server from the plugin runtime' }
