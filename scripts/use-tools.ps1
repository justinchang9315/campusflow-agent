# 把專案內嵌的 Node 24 與 pnpm 加到「目前這個終端機」的 PATH。
#
# 用法（注意最前面那個點和空格，這叫 dot-source，少了就沒效果）：
#   . .\scripts\use-tools.ps1
#
# 為什麼需要這個：
#   - .tools/ 裡的 Node 24 與 pnpm 是隨專案帶的，沒有裝進系統
#   - start-local.ps1 自己會設 PATH，但那是子行程，設定不會留在你的終端機
#   - 系統若裝了較舊的 Node（本機是 v20.11），必須讓內嵌版排在前面，
#     否則 node:sqlite 的 DatabaseSync 與 process.loadEnvFile 都不存在

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$nodeDir = Join-Path $repoRoot ".tools\node-v24.21.0-win-x64"
$pnpmBin = Join-Path $repoRoot ".tools\pnpm\bin"

if (-not (Test-Path -LiteralPath (Join-Path $nodeDir "node.exe"))) {
  throw "找不到內嵌的 Node.js：$nodeDir"
}
if (-not (Test-Path -LiteralPath (Join-Path $pnpmBin "pnpm.cmd"))) {
  throw "找不到內嵌的 pnpm：$pnpmBin"
}

# 先移除舊的注入，避免反覆 dot-source 讓 PATH 越來越長
$cleaned = ($env:Path -split ';' | Where-Object { $_ -ne $nodeDir -and $_ -ne $pnpmBin }) -join ';'
$env:Path = "$nodeDir;$pnpmBin;$cleaned"

$nodeVersion = (& node --version)
$pnpmVersion = (& pnpm --version)

Write-Host "已設定本終端機的工具路徑：" -ForegroundColor Green
Write-Host "  node  $nodeVersion   $nodeDir"
Write-Host "  pnpm  $pnpmVersion        $pnpmBin"

if ($nodeVersion -notmatch '^v2[2-9]|^v[3-9]\d') {
  Write-Host "  警告：Node 版本低於 22，node:sqlite 不可用" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "現在可以直接用 pnpm 了。常用指令：" -ForegroundColor Cyan
Write-Host "  pnpm --filter @workspace/api-server run ingest     建立 RAG 索引"
Write-Host "  pnpm --filter @workspace/api-server run eval-rag   評測檢索品質"
Write-Host "  pnpm run typecheck                                 全專案型別檢查"
Write-Host ""
Write-Host "注意：只對目前這個終端機有效，開新視窗要再執行一次。"
