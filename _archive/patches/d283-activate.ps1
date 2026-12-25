# D283 one-shot activation, frontend only. Orchestrates the approved scripts (release-gate, build, deploy-dist).
# Steps: checks > snapshot > build > deploy > commit > push.
# The unapproved D277 call screens are set aside during the build and restored at the end, whatever happens.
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
$paths = @('src','bricks','vite.config.ts','public/manifest.json','public/manifest-android-md.json','public/manifest-android-hd.json','public/error-handler.js',
  'public/icon-launcher-216.png','public/icon-launcher-332.png','public/splash-blank-320.png','public/splash-blank-512.png','.agents/skills/inftele-architecture/SKILL.md',
  'index.html','public/app-icon-192.png','public/app-icon-512.png','public/app-icon-maskable-192.png','public/app-icon-maskable-512.png','_archive/tests/d283-instant-splash','_archive/tests/d282-duty-schedule-splash','_archive/patches/d283-activate.ps1')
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

Step 'Snapshot' { node scripts/verify-bricks.mjs --snapshot }
Step 'Build' { npm run build }
Step 'Deploy' { powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-dist.ps1 }

Step 'Stage' { git add -A -- $paths }
Step 'Commit' { git commit -m 'feat(splash): D283 splash starts with the page, ministry emblem as app icon' -m 'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>' }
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
