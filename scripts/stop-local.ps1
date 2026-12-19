$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$pidFile = Join-Path $projectRoot 'results/server.pid'
if (-not (Test-Path -LiteralPath $pidFile)) { Write-Host 'No hay un servidor iniciado por el acceso directo.'; exit 0 }
$serverProcessId = [int](Get-Content -LiteralPath $pidFile)
$serverEntry = Join-Path $projectRoot 'server/index.js'
$candidate = Get-CimInstance Win32_Process -Filter "ProcessId = $serverProcessId" -ErrorAction SilentlyContinue
if ($candidate -and $candidate.Name -eq 'node.exe' -and $candidate.CommandLine.Contains($serverEntry)) {
  Stop-Process -Id $serverProcessId
  Write-Host 'Visor detenido.'
} else { Write-Host 'El proceso original ya no esta activo. No se cerro ningun otro programa.' }
Remove-Item -LiteralPath $pidFile
