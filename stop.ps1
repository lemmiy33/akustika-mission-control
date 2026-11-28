$ErrorActionPreference = 'SilentlyContinue'

foreach ($port in @(4316, 4317)) {
  $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  if ($conns) {
    $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($p in $pids) {
      if ($p -gt 0) {
        Stop-Process -Id $p -Force -ErrorAction SilentlyContinue
        Write-Host "[stop] Stopped process $p listening on port $port"
      }
    }
  } else {
    Write-Host "[stop] Port $port is already free."
  }
}
