# D274 one-shot activation. Orchestrates the approved scripts only (release-gate, build, deploy-dist).
# Steps: checks > backup > live rehearsal with ROLLBACK > apply (one transaction) > snapshot > build > deploy > commit > push.
# Any failure stops the run. VPS_PW is read from the Windows environment and never printed.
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
$paths = @('src','bricks','supabase/migrations','.agents/skills/inftele-architecture/SKILL.md',
  '_archive/tests/d274-notifications','_archive/patches/d274-activate.ps1','_archive/patches/d274-db.sh')

if ((git branch --show-current) -ne 'main') { throw 'Current branch is not main' }
Step 'Fetch GitHub' { git fetch origin }
if ((git rev-list --count 'main..origin/main') -ne '0') { throw 'origin/main has newer commits. Pull first.' }
Step 'TypeScript' { node node_modules/typescript/bin/tsc --noEmit -p tsconfig.app.json }

$db = '/home/muslim/d274'
Step 'Upload SQL' { & $plink -batch -pw $pw $target "mkdir -p $db" }
Step 'Upload files' { & $pscp -batch -pw $pw '_archive\patches\d274-db.sh' 'supabase\migrations\20261225040000_d274_notification_lockdown.sql' "${target}:$db/" }
Step 'Backup + rehearsal (ROLLBACK)' { & $plink -batch -pw $pw $target "bash $db/d274-db.sh rehearse" }
Step 'Apply to database' { & $plink -batch -pw $pw $target "bash $db/d274-db.sh apply" }

Step 'Snapshot' { node scripts/verify-bricks.mjs --snapshot }
Step 'Build' { npm run build }
Step 'Deploy' { powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-dist.ps1 }

Step 'Stage' { git add -A -- $paths }
Step 'Commit' { git commit -m 'fix(security): D274 server-only notification writes, block forged notifications' -m 'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>' }
Step 'Push main' { git push origin main }
# Second branch follows main only when it can fast-forward. No forced push.
git merge-base --is-ancestor codex/application-gateway-isolation main
if ($LASTEXITCODE -eq 0) {
  Step 'Align second branch' { git branch -f codex/application-gateway-isolation main }
  Step 'Push second branch' { git push origin codex/application-gateway-isolation }
} else { Write-Host 'Second branch has its own commits; left untouched.' -ForegroundColor Yellow }
Write-Host "`nDONE. Commit $(git rev-parse --short HEAD), release $((Get-Content dist\version.json -Raw | ConvertFrom-Json).version)" -ForegroundColor Green
