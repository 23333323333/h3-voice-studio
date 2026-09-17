Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $Root
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'node not found in PATH. Need Node.js 18+.'
}
if (-not (Test-Path -LiteralPath (Join-Path $Root '.env'))) {
  Write-Warning 'No .env next to this script. Copy .env.example to .env. Planning still works; AutoDL power/render will fail without AUTODL_TOKEN.'
}
if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
  Write-Warning 'python not found in PATH. Install Python 3 and pip install -r requirements.txt before enqueue/render or power on.'
}
Write-Host 'film site http://127.0.0.1:9906/'
node studio/server.mjs
