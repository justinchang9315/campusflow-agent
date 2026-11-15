$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$pidFile = Join-Path $repoRoot ".runtime\local-processes.json"

if (-not (Test-Path -LiteralPath $pidFile)) {
  Write-Host "No CampusFlow process file was found."
  exit 0
}

$processes = Get-Content -Raw -LiteralPath $pidFile | ConvertFrom-Json

foreach ($property in $processes.PSObject.Properties) {
  $process = Get-Process -Id ([int]$property.Value) -ErrorAction SilentlyContinue
  if ($process) {
    Stop-Process -Id $process.Id
    Write-Host "Stopped $($property.Name) process $($process.Id)."
  }
}

Remove-Item -LiteralPath $pidFile -Force
