# ctx-ladder.ps1 —— 模型恢复后，在一台真机上测出上下文阶梯预算
#
# 用法：
#   pwsh -File scripts\ctx-ladder.ps1 -Model "D:\...\Spark-...-Q5_K_M.gguf"
#   pwsh -File scripts\ctx-ladder.ps1 -Model <gguf> -Kv q4_0 -Parallel 1
#
# 输出：控制台表格 + ctx-ladder-<时间>.csv
# 每个点只跑 llama-fit-params，秒级返回，不加载权重。

param(
  [Parameter(Mandatory = $true)][string]$Model,
  [string]$FitBin = "",
  [int[]]$Ctx = @(65536, 131072, 196608, 262144, 393216, 524288, 786432, 1048576),
  [string[]]$Kv = @("f16", "q8_0", "q4_0"),
  [int]$Parallel = 1,
  [int]$Ngl = 99
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $Model)) { throw "模型不存在：$Model" }

if ([string]::IsNullOrWhiteSpace($FitBin)) {
  $FitBin = Join-Path $PSScriptRoot "..\runtime\llama.cpp\llama-fit-params.exe"
  if (-not (Test-Path $FitBin)) {
    $cand = Join-Path $env:DSH_HOME "local-llm\llama.cpp\llama-fit-params.exe"
    if ($env:DSH_HOME -and (Test-Path $cand)) { $FitBin = $cand }
    else { throw "找不到 llama-fit-params.exe，请用 -FitBin 指定" }
  }
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$csv = Join-Path (Get-Location) "ctx-ladder-$stamp.csv"
$rows = @()

foreach ($k in $Kv) {
  foreach ($c in $Ctx) {
    Write-Host ("-> ctx={0,8}  kv={1,-5} parallel={2}" -f $c, $k, $Parallel) -NoNewline
    # 参数与 lib/vram.js:56-66 保持一致，避免额外开关导致估算器报错
    $out = & $FitBin -m $Model -c $c --parallel $Parallel -ctk $k -ctv $k 2>&1 | Out-String
    $model = if ($out -match "model[^\d]*([\d.]+)\s*MiB") { [double]$Matches[1] } else { 0 }
    $ctxMb = if ($out -match "context[^\d]*([\d.]+)\s*MiB") { [double]$Matches[1] } else { 0 }
    $comp = if ($out -match "compute[^\d]*([\d.]+)\s*MiB") { [double]$Matches[1] } else { 0 }
    $total = $model + $ctxMb + $comp
    $perTok = if ($c -gt 0) { [math]::Round($ctxMb * 1024 / $c, 2) } else { 0 }
    Write-Host ("  -> total={0,8:F0} MiB  kv/token={1} KiB" -f $total, $perTok)
    if ($total -eq 0) { Write-Host $out }
    $rows += [pscustomobject]@{
      kv = $k; ctx = $c; parallel = $Parallel; ngl = $Ngl
      modelMb = [math]::Round($model, 0); ctxMb = [math]::Round($ctxMb, 0)
      computeMb = [math]::Round($comp, 0); totalMb = [math]::Round($total, 0)
      kvKiBPerToken = $perTok
    }
  }
}

$rows | Export-Csv -Path $csv -NoTypeInformation -Encoding UTF8
Write-Host ""
$rows | Format-Table -AutoSize
Write-Host "CSV: $csv"
