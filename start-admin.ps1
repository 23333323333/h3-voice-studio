Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $Root
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'node not found in PATH. Need Node.js 18+.'
}
Write-Host 'admin site http://127.0.0.1:9907/'
Write-Host 'first start prints a one-time password to this terminal unless H3_ADMIN_PASSWORD is set'
node studio/admin-server.mjs
