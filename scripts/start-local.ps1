$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = (Resolve-Path (Join-Path $scriptDir "..")).Path
$runtimeDir = Join-Path $root ".runtime"
$appPidFile = Join-Path $runtimeDir "app.pid"
$ollamaPidFile = Join-Path $runtimeDir "ollama.pid"

New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
Set-Location $root

function Test-OllamaApi {
  try {
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -UseBasicParsing -TimeoutSec 2
    return $resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500
  } catch {
    return $false
  }
}

function Wait-Http {
  param(
    [Parameter(Mandatory = $true)][string]$Url,
    [int]$Seconds = 40
  )
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
      if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500) { return $true }
    } catch {}
    Start-Sleep -Milliseconds 700
  }
  return $false
}

if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
  $defaultOllama = "C:\Users\Administrator\AppData\Local\Programs\Ollama\ollama.exe"
  if (Test-Path $defaultOllama) {
    $env:Path = "$([System.IO.Path]::GetDirectoryName($defaultOllama));$env:Path"
  } else {
    Write-Host "未检测到 Ollama。请先安装并确保 ollama 在 PATH 中。" -ForegroundColor Red
    exit 1
  }
}

if (-not (Test-OllamaApi)) {
  Write-Host "正在启动 Ollama 服务..." -ForegroundColor Yellow
  $ollamaProc = Start-Process -FilePath "ollama" -ArgumentList "serve" -PassThru -WindowStyle Minimized
  $ollamaProc.Id | Out-File -FilePath $ollamaPidFile -Encoding ascii -Force
  if (-not (Wait-Http -Url "http://127.0.0.1:11434/api/tags" -Seconds 25)) {
    Write-Host "Ollama 服务启动失败，请检查安装或端口占用。" -ForegroundColor Red
    exit 1
  }
} else {
  Write-Host "检测到 Ollama 已在运行。" -ForegroundColor Green
}

if (-not (Test-Path (Join-Path $root "node_modules"))) {
  Write-Host "首次运行，正在安装依赖..." -ForegroundColor Yellow
  npm install
}

Write-Host "正在启动应用（http://127.0.0.1:3000）..." -ForegroundColor Yellow
$cmdArgs = "/c cd /d `"$root`" && npm run dev -- --host 127.0.0.1 --port 3000 1>vite-dev.out.log 2>vite-dev.err.log"
$appProc = Start-Process -FilePath "cmd.exe" -ArgumentList $cmdArgs -PassThru
$appProc.Id | Out-File -FilePath $appPidFile -Encoding ascii -Force

if (Wait-Http -Url "http://127.0.0.1:3000" -Seconds 35) {
  Start-Process "http://127.0.0.1:3000"
  Write-Host "启动完成。可用 stop-local.cmd 一键停止。" -ForegroundColor Green
} else {
  Write-Host "页面未及时就绪，请查看 vite-dev.err.log。" -ForegroundColor Yellow
}
