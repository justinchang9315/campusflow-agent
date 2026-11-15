$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$nodeExe = Join-Path $repoRoot ".tools\node-v24.21.0-win-x64\node.exe"
$pnpmCmd = Join-Path $repoRoot ".tools\pnpm\bin\pnpm.cmd"
$runtimeDir = Join-Path $repoRoot ".runtime"
$pidFile = Join-Path $runtimeDir "local-processes.json"

if (-not (Test-Path -LiteralPath $nodeExe)) {
  throw "Local Node.js 24 was not found at $nodeExe"
}

if (-not (Test-Path -LiteralPath $pnpmCmd)) {
  throw "Local pnpm was not found at $pnpmCmd"
}

New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null

function Test-LocalUrl([string]$Url) {
  try {
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
    return $response.StatusCode -eq 200
  } catch {
    return $false
  }
}

$nodeDir = Split-Path -Parent $nodeExe
$pnpmBin = Split-Path -Parent $pnpmCmd
$env:Path = "$nodeDir;$pnpmBin;$env:Path"

Push-Location $repoRoot
try {
  & $pnpmCmd --filter @workspace/api-server run build
  if ($LASTEXITCODE -ne 0) {
    throw "API build failed with exit code $LASTEXITCODE"
  }

  $processes = [ordered]@{}

  if (Test-LocalUrl "http://127.0.0.1:5000/api/healthz") {
    Write-Host "API is already running at http://127.0.0.1:5000"
  } else {
    $api = Start-Process `
      -FilePath $nodeExe `
      -ArgumentList @("artifacts/api-server/dist/index.mjs") `
      -WorkingDirectory $repoRoot `
      -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $runtimeDir "api.stdout.log") `
      -RedirectStandardError (Join-Path $runtimeDir "api.stderr.log") `
      -PassThru
    $processes.api = $api.Id
  }

  if (Test-LocalUrl "http://127.0.0.1:5173/") {
    Write-Host "Web app is already running at http://127.0.0.1:5173"
  } else {
    $web = Start-Process `
      -FilePath $nodeExe `
      -ArgumentList @("node_modules/vite/bin/vite.js", "--config", "vite.config.ts", "--host", "127.0.0.1") `
      -WorkingDirectory (Join-Path $repoRoot "artifacts\campus-agent") `
      -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $runtimeDir "web.stdout.log") `
      -RedirectStandardError (Join-Path $runtimeDir "web.stderr.log") `
      -PassThru
    $processes.web = $web.Id
  }

  if ($processes.Count -gt 0) {
    $processes | ConvertTo-Json | Set-Content -LiteralPath $pidFile -Encoding UTF8
  }

  for ($attempt = 0; $attempt -lt 20; $attempt++) {
    if (
      (Test-LocalUrl "http://127.0.0.1:5000/api/healthz") -and
      (Test-LocalUrl "http://127.0.0.1:5173/api/healthz")
    ) {
      Write-Host "CampusFlow is ready at http://127.0.0.1:5173"
      exit 0
    }
    Start-Sleep -Milliseconds 250
  }

  throw "Local services did not become ready. Check the logs in $runtimeDir"
} finally {
  Pop-Location
}
