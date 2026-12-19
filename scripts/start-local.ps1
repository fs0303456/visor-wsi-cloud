param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Set-Location -LiteralPath $projectRoot
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { throw 'Instala Node.js 24 LTS para abrir el visor.' }
try { $running = Invoke-RestMethod 'http://127.0.0.1:8000/api/health' -TimeoutSec 2 } catch { $running = $null }
if ($running.application -eq 'visor-wsi-cloud') {
  $serverEntry = Join-Path $projectRoot 'server/index.js'
  $pidFile = Join-Path $projectRoot 'results/server.pid'
  $candidate = if (Test-Path -LiteralPath $pidFile) {
    $recordedProcessId = 0
    if ([int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$recordedProcessId) -and $recordedProcessId -gt 0) {
      Get-CimInstance Win32_Process -Filter "ProcessId = $recordedProcessId" -ErrorAction SilentlyContinue
    }
  }
  if (-not $candidate) {
    $listener = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq 8000 -and $_.OwningProcess -gt 0 } | Select-Object -First 1
    $candidate = if ($listener) { Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)" -ErrorAction SilentlyContinue }
  }
  $projectServer = $candidate -and $candidate.Name -eq 'node.exe' -and $candidate.CommandLine.Contains($serverEntry)
  $sourceFiles = @(Get-ChildItem -LiteralPath (Join-Path $projectRoot 'server'), (Join-Path $projectRoot 'viewer') -File -Recurse)
  $sourceFiles += Get-Item -LiteralPath (Join-Path $projectRoot 'package.json'), (Join-Path $projectRoot 'package-lock.json'), (Join-Path $projectRoot 'vite.config.js')
  $newestSource = ($sourceFiles | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc
  if ($projectServer -and $newestSource -gt $candidate.CreationDate.ToUniversalTime()) {
    Write-Host 'Se detectaron cambios. Actualizando el servidor local...'
    # Only restart the Node process serving this exact workspace.
    Stop-Process -Id $candidate.ProcessId
    Wait-Process -Id $candidate.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
  } else {
    if (-not $NoBrowser) { Start-Process 'http://localhost:8000' }
    Write-Host 'El visor ya estaba abierto: http://localhost:8000'
    exit 0
  }
}
if (-not (Test-Path -LiteralPath 'node_modules')) {
  & npm.cmd ci
  if ($LASTEXITCODE -ne 0) { throw 'No se pudieron instalar las dependencias. Comprueba la conexion a Internet.' }
}
& npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar el visor.' }
$results = Join-Path $projectRoot 'results'
New-Item -ItemType Directory -Path $results -Force | Out-Null
$entry = Join-Path $projectRoot 'server/index.js'
$process = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList @('--env-file-if-exists=.env', "`"$entry`"") -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $results 'server.log') -RedirectStandardError (Join-Path $results 'server-error.log')
Set-Content -LiteralPath (Join-Path $results 'server.pid') -Value $process.Id
for ($attempt = 0; $attempt -lt 40; $attempt++) {
  Start-Sleep -Milliseconds 250
  if ($process.HasExited) { throw 'El visor no pudo iniciarse. Revisa results/server-error.log y comprueba que el puerto 8000 este libre.' }
  try { $health = Invoke-RestMethod 'http://127.0.0.1:8000/api/health' -TimeoutSec 1 } catch { continue }
  if ($health.application -eq 'visor-wsi-cloud') {
    if (-not $NoBrowser) { Start-Process 'http://localhost:8000' }
    Write-Host 'Visor abierto. Usa Detener-visor.cmd para cerrarlo.'
    exit 0
  }
}
throw 'El servidor no respondio. Revisa results/server-error.log. Los accesos directos usan el puerto 8000.'
