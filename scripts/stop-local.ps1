$ErrorActionPreference = "SilentlyContinue"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = (Resolve-Path (Join-Path $scriptDir "..")).Path
$runtimeDir = Join-Path $root ".runtime"
$appPidFile = Join-Path $runtimeDir "app.pid"
$ollamaPidFile = Join-Path $runtimeDir "ollama.pid"

function Stop-ByPidFile {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Name
  )
  if (-not (Test-Path $Path)) { return $false }
  $pidText = (Get-Content $Path -Raw).Trim()
  $pid = 0
  if (-not [int]::TryParse($pidText, [ref]$pid)) { return $false }
  $proc = Get-Process -Id $pid -ErrorAction SilentlyContinue
  if ($proc) {
    Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue
    Write-Host "已停止 $Name 进程: $pid" -ForegroundColor Green
    Remove-Item $Path -Force -ErrorAction SilentlyContinue
    return $true
  }
  Remove-Item $Path -Force -ErrorAction SilentlyContinue
  return $false
}

$appStopped = Stop-ByPidFile -Path $appPidFile -Name "应用"
$ollamaStopped = Stop-ByPidFile -Path $ollamaPidFile -Name "Ollama"

# 兜底：如果没有 pid 文件，按命令行特征尝试关闭 vite 3000 实例
if (-not $appStopped) {
  $targets = Get-CimInstance Win32_Process | Where-Object {
    $_.Name -match "node|cmd" -and $_.CommandLine -match "vite" -and $_.CommandLine -match "127.0.0.1" -and $_.CommandLine -match "3000"
  }
  foreach ($p in $targets) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host "已停止应用相关进程: $($p.ProcessId)" -ForegroundColor Green
  }
}

Write-Host "停止完成。" -ForegroundColor Green

