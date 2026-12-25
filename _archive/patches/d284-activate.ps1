# D284: send-notification only (no site build). Function > snapshot > commit > push. D277 call screens are set aside and restored.
$ErrorActionPreference = 'Stop'
Set-Location 'D:\InfTeleKarbala'
$plink = 'C:\Program Files\PuTTY\plink.exe'; $pscp = 'C:\Program Files\PuTTY\pscp.exe'; $target = 'muslim@10.56.3.3'
$pw = $env:VPS_PW; if (-not $pw) { $pw = [Environment]::GetEnvironmentVariable('VPS_PW','User') }
if (-not $pw) { throw 'VPS_PW is not set' }
$env:VPS_PW = $pw
function Step($name, [scriptblock]$body) {
  Write-Host "`n=== $name"; $global:LASTEXITCODE = 0; & $body
  if ($LASTEXITCODE -ne 0) { throw "STOPPED at: $name (exit $LASTEXITCODE)" }
}
$paths = @('supabase/functions/send-notification','bricks','.agents/skills/inftele-architecture/SKILL.md','_archive/tests/d280-push-subscription/edge.mjs',
  '_archive/diagnostics/d284-push-sleep','_archive/patches/d284-activate.ps1','_archive/patches/d284-fn.sh')
$calls = @('src/components/call/CallOverlay.tsx','src/components/call/CallOverlayWrapper.tsx','src/context/CallContext.tsx')
if ((git branch --show-current) -ne 'main') { throw 'Current branch is not main' }
Step 'Fetch GitHub' { git fetch origin }
if ((git rev-list --count 'main..origin/main') -ne '0') { throw 'origin/main has newer commits. Pull first.' }
$hold = '_archive\patches\d277-wip-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
New-Item -ItemType Directory -Force -Path $hold | Out-Null
foreach ($f in $calls) { Copy-Item -LiteralPath $f -Destination $hold }
try {
Step 'Set D277 aside' { git checkout -- $calls }
Step 'Function test' { node _archive/tests/d280-push-subscription/edge.mjs }
$db = '/home/muslim/d284'
Step 'Folder' { & $plink -batch -pw $pw $target "mkdir -p $db" }
Step 'Upload script' { & $pscp -batch -pw $pw '_archive\patches\d284-fn.sh' "${target}:$db/" }
Step 'Upload function' { & $pscp -batch -pw $pw 'supabase\functions\send-notification\index.ts' "${target}:$db/send-notification.ts" }
Step 'Deploy function' { & $plink -batch -pw $pw $target "bash $db/d284-fn.sh 80b13d0009c81f127514544ba00c714005b5338b90e8777fe40661d9ab00fe96" }
Step 'Snapshot' { node scripts/verify-bricks.mjs --snapshot }
Step 'Stage' { git add -A -- $paths }
Step 'Commit' { git commit -m 'fix(push): D284 correct delivery result, keep notifications for a day' -m 'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>' }
Step 'Push main' { git push origin main }
git merge-base --is-ancestor codex/application-gateway-isolation main
if ($LASTEXITCODE -eq 0) {
  Step 'Align second branch' { git branch -f codex/application-gateway-isolation main }
  Step 'Push second branch' { git push origin codex/application-gateway-isolation }
} else { Write-Host 'Second branch has its own commits; left untouched.' }
Write-Host "`nDONE. Commit $(git rev-parse --short HEAD)"
} finally {
  foreach ($f in $calls) { Copy-Item -LiteralPath (Join-Path $hold (Split-Path $f -Leaf)) -Destination $f -Force }
  Write-Host 'D277 call files restored.'
}
