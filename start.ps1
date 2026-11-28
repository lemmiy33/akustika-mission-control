$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

function Test-PortOpen {
  param([int]$Port)
  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  return ($null -ne $conn)
}

if (-not (Test-Path (Join-Path $Root 'node_modules'))) {
  Write-Host '[start] Installing root dependencies...'
  npm install
}
if (-not (Test-Path (Join-Path $Root 'server\node_modules'))) {
  Write-Host '[start] Installing server dependencies...'
  npm --prefix server install
}
if (-not (Test-Path (Join-Path $Root 'web\node_modules'))) {
  Write-Host '[start] Installing web dependencies...'
  npm --prefix web install
}

node scripts/card.mjs

$daemonUp = Test-PortOpen -Port 4317
$webUp = Test-PortOpen -Port 4316

if (-not $daemonUp) {
  Write-Host '[start] Starting daemon on port 4317...'
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "cd /d `"$Root\server`" && npm run start" -WindowStyle Minimized
} else {
  Write-Host '[start] Daemon already running on port 4317.'
}

if (-not $webUp) {
  Write-Host '[start] Starting web UI on port 4316...'
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "cd /d `"$Root\web`" && npm run dev" -WindowStyle Minimized
} else {
  Write-Host '[start] Web UI already running on port 4316.'
}

for ($i = 0; $i -lt 50; $i++) {
  if ((Test-PortOpen -Port 4316) -and (Test-PortOpen -Port 4317)) {
    break
  }
  Start-Sleep -Milliseconds 400
}

if (-not $env:NO_BROWSER) {
  Start-Process 'http://localhost:4316'
}
Write-Host '[start] Hikayatsuki Mission Control is ready at http://localhost:4316'
