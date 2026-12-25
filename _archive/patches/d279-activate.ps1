# D279 one-shot activation. Orchestrates the approved scripts only (release-gate, build, deploy-dist).
# Steps: checks > backup > live rehearsal with ROLLBACK > apply (one transaction) > send-notification > snapshot > build > deploy > commit > push.
# The unapproved D277 call screens are set aside during the build and restored at the end, whatever happens.
# Usage: d279-activate.ps1 [-RehearseOnly | -AfterDatabase]  (-AfterDatabase: migration already applied, continue from the function)
# Any failure stops the run. VPS_PW is read from the Windows environment and never printed.
param([switch]$RehearseOnly, [switch]$AfterDatabase)
$ErrorActionPreference = 'Stop'
Set-Location 'D:\InfTeleKarbala'
$plink = 'C:\Program Files\PuTTY\plink.exe'; $pscp = 'C:\Program Files\PuTTY\pscp.exe'; $target = 'muslim@10.56.3.3'
$pw = $env:VPS_PW; if (-not $pw) { $pw = [Environment]::GetEnvironmentVariable('VPS_PW','User') }
if (-not $pw) { throw 'VPS_PW is not set' }
$env:VPS_PW = $pw
function Step($name, [scriptblock]$body) {
  Write-Host "`n=== $name" -ForegroundColor Cyan
  $global:LASTEXITCODE = 0
  & $body
  if ($LASTEXITCODE -ne 0) { throw "STOPPED at: $name (exit $LASTEXITCODE)" }
}
$paths = @('src','bricks','supabase/migrations/20261225080000_d279_leave_execution.sql','supabase/functions/send-notification','.agents/skills/inftele-architecture/SKILL.md',
  '_archive/tests/d279-leave-execution','_archive/tests/d279-ui/app.tsx','_archive/tests/d279-ui/build.mjs','_archive/tests/d279-ui/policy.ts','_archive/tests/d279-ui/policy.mjs','_archive/tests/d279-ui/mock-supabase.ts',
  '_archive/diagnostics/d279-probe2_out.txt','_archive/patches/d279-activate.ps1','_archive/patches/d279-db.sh')
$calls = @('src/components/call/CallOverlay.tsx','src/components/call/CallOverlayWrapper.tsx','src/context/CallContext.tsx')

if ((git branch --show-current) -ne 'main') { throw 'Current branch is not main' }
Step 'Fetch GitHub' { git fetch origin }
if ((git rev-list --count 'main..origin/main') -ne '0') { throw 'origin/main has newer commits. Pull first.' }
# D277 files: copied first, then returned to the committed version for the build
$hold = '_archive\patches\d277-wip-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
New-Item -ItemType Directory -Force -Path $hold | Out-Null
foreach ($f in $calls) { Copy-Item -LiteralPath $f -Destination $hold }
try {
Step 'Set D277 aside' { git checkout -- $calls }
Step 'TypeScript' { node node_modules/typescript/bin/tsc --noEmit -p tsconfig.app.json }

$db = '/home/muslim/d279'
Step 'Upload SQL' { & $plink -batch -pw $pw $target "mkdir -p $db" }
Step 'Upload files' { & $pscp -batch -pw $pw '_archive\patches\d279-db.sh' 'supabase\migrations\20261225080000_d279_leave_execution.sql' "${target}:$db/" }
if (-not $AfterDatabase) {
Step 'Backup + rehearsal (ROLLBACK)' { & $plink -batch -pw $pw $target "bash $db/d279-db.sh rehearse" }
if ($RehearseOnly) { Write-Host 'Rehearsal finished. Nothing was changed.' -ForegroundColor Green; return }
Step 'Apply to database' { & $plink -batch -pw $pw $target "bash $db/d279-db.sh apply" }
}
Step 'Upload function' { & $pscp -batch -pw $pw 'supabase\functions\send-notification\index.ts' "${target}:$db/send-notification.ts" }
Step 'Deploy function' { & $plink -batch -pw $pw $target "bash $db/d279-db.sh functions" }

Step 'Snapshot' { node scripts/verify-bricks.mjs --snapshot }
Step 'Build' { npm run build }
Step 'Deploy' { powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-dist.ps1 }

Step 'Stage' { git add -A -- $paths }
Step 'Commit' { git commit -m 'feat(leave): D279 execution on manager silence, substitute timeout, month close' -m 'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>' }
Step 'Push main' { git push origin main }
# Second branch follows main only when it can fast-forward. No forced push.
git merge-base --is-ancestor codex/application-gateway-isolation main
if ($LASTEXITCODE -eq 0) {
  Step 'Align second branch' { git branch -f codex/application-gateway-isolation main }
  Step 'Push second branch' { git push origin codex/application-gateway-isolation }
} else { Write-Host 'Second branch has its own commits; left untouched.' -ForegroundColor Yellow }
Write-Host "`nDONE. Commit $(git rev-parse --short HEAD), release $((Get-Content dist\version.json -Raw | ConvertFrom-Json).version)" -ForegroundColor Green
} finally {
  foreach ($f in $calls) { Copy-Item -LiteralPath (Join-Path $hold (Split-Path $f -Leaf)) -Destination $f -Force }
  Write-Host 'D277 call files restored.'
}
