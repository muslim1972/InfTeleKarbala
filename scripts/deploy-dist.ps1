# ============================================================
# نشر dist إلى VPS — مقارنة MD5 ثم رفع المتغيّرات فقط ثم تحقق
# الاستخدام: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-dist.ps1
# المتطلبات: PuTTY (plink/pscp) + بناء محلي طازج في dist/
# ملاحظة: الـ chunks القديمة تبقى على VPS لتوافق كاش المستخدمين
# ============================================================
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'ops/release-gate.mjs') deploy
if ($LASTEXITCODE -ne 0) { throw 'Pre-deployment checks failed. See _archive/data/release.' }
$pscp = 'C:\Program Files\PuTTY\pscp.exe'
$plink = 'C:\Program Files\PuTTY\plink.exe'
# كلمة السر من متغير البيئة VPS_PW (يُضبط مرة بـ setx) — لا تُكتب في الملفات
$pw = $env:VPS_PW; if (-not $pw) { $pw = [Environment]::GetEnvironmentVariable('VPS_PW','User') }
if (-not $pw) { throw 'VPS_PW غير مضبوط: setx VPS_PW "..." ثم أعد المحاولة' }
$host_ = 'muslim@10.56.3.3'
$localDist = 'D:\InfTeleKarbala\dist'
$root = 'D:\InfTeleKarbala'
$remoteBase = '/home/muslim/inftelekarbala/dist'
$release = Get-Content -LiteralPath (Join-Path $localDist 'version.json') -Raw | ConvertFrom-Json
if ($release.version -notmatch '^[0-9]+\.[0-9]{2}$' -or [int]$release.sequence -lt 1) { throw 'Invalid release' }
& $plink -batch -pw $pw $host_ 'mkdir /home/muslim/.inftele-dist-lock'
if ($LASTEXITCODE -ne 0) { throw 'Deployment lock unavailable' }
try {
$published = & $plink -batch -pw $pw $host_ 'cd /home/muslim/inftelekarbala/dist && if test -f version.json; then cat version.json; elif test -f index.html && ! grep -q app-release index.html; then echo null; else exit 1; fi'
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify current version' }
$previous = $published | ConvertFrom-Json
if (($published -ne 'null' -and !$previous.sequence) -or ([int]$previous.sequence + 1) -ne $release.sequence) {
    throw 'Release already published or stale. Rebuild before deploying.'
}
Write-Host "VPS release $($release.version)"
# الملفات المولَّدة تُكتب في مجلد مؤقت — لا مخلفات في scripts/
$tmp = Join-Path $env:TEMP 'ftth-deploy'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$md5List = Join-Path $tmp 'dist-local-md5.txt'
$cmpLocal = Join-Path $tmp 'dist-cmp-local.txt'

# 1) قائمة MD5 المحلية (UTF-8 بلا BOM — أسماء عربية)
$files = Get-ChildItem $localDist -Recurse -File |
    Where-Object { $_.FullName -notmatch '\\assets\\(media|gis-samples)\\' }
$lines = $files | ForEach-Object {
    $rel = $_.FullName.Substring($localDist.Length).Replace('\', '/')
    $h = (Get-FileHash $_.FullName -Algorithm MD5).Hash.ToLower()
    "$h $rel"
}
[System.IO.File]::WriteAllLines(
    $md5List, $lines,
    [System.Text.UTF8Encoding]::new($false))
Write-Host "محلياً: $($lines.Count) ملف"

# 2) رفع الأدوات وتشغيل المقارنة على VPS
& $pscp -batch -pw $pw $md5List "$root\scripts\dist-cmp-remote.sh" muslim@10.56.3.3:/tmp/ | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'فشل رفع أدوات المقارنة' }
& $plink -batch -pw $pw $host_ 'sed -i s/\r$//g /tmp/dist-cmp-remote.sh; bash /tmp/dist-cmp-remote.sh'
if ($LASTEXITCODE -ne 0) { throw 'فشلت المقارنة البعيدة' }

# 3) جلب النتيجة ورفع DIFF/MISSING فقط
& $plink -batch -pw $pw $host_ 'cat /tmp/dist-cmp.txt' |
    Out-File $cmpLocal -Encoding utf8
if ($LASTEXITCODE -ne 0 -or @(Get-Content $cmpLocal).Count -ne $lines.Count) { throw 'Incomplete MD5 comparison' }
$toUpload = @(Get-Content $cmpLocal |
    Where-Object { $_ -match '^(DIFF|MISSING) (.+)$' } |
    ForEach-Object { $Matches[2].Trim() } |
    Sort-Object { if ($_ -eq '/version.json') { 4 } elseif ($_ -eq '/sw.js') { 3 } elseif ($_ -eq '/index.html') { 2 } elseif ($_ -match '/index\.html$') { 1 } else { 0 } })
Write-Host "للرفع: $($toUpload.Count) ملف"

# Hashed assets are immutable. Send them before exposing the entry points.
$chunks = @($toUpload | Where-Object { $_ -match '^/assets/[A-Za-z0-9_.-]+\.(js|css)$' })
for ($start = 0; $start -lt $chunks.Count; $start += 24) {
    $end = [Math]::Min($start + 23, $chunks.Count - 1)
    $batch = @($chunks[$start..$end] | ForEach-Object { Join-Path $localDist $_.TrimStart('/') })
    & $pscp -batch -pw $pw @batch "${host_}:$remoteBase/assets/" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Asset batch upload failed' }
    Write-Host "Assets $($end + 1)/$($chunks.Count)"
}
$i = $chunks.Count
foreach ($rel in $toUpload) {
    if ($chunks -contains $rel) { continue }
    $i++
    $localPath = Join-Path $localDist ($rel.Replace('/', '\'))
    $remotePath = "$remoteBase$rel"
    $remoteDir = (Split-Path $remotePath -Parent).Replace('\', '/')
    & $plink -batch -pw $pw $host_ "mkdir -p '$remoteDir'" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Directory failed: $rel" }
    if ($rel -eq '/version.json') {
        $pending = & $plink -batch -pw $pw $host_ 'bash /tmp/dist-cmp-remote.sh >/dev/null && grep -v ^SAME /tmp/dist-cmp.txt'
        if ($LASTEXITCODE -ne 0 -or @($pending).Count -ne 1 -or $pending -notmatch '^(DIFF|MISSING) /version\.json$') { throw 'Incomplete release before marker' }
    }
    & $pscp -batch -pw $pw $localPath "${host_}:$remotePath.next" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Upload failed: $rel" }
    & $plink -batch -pw $pw $host_ "mv -f '$remotePath.next' '$remotePath'"
    if ($LASTEXITCODE -ne 0) { throw "Publish failed: $rel" }
    Write-Host "[$i/$($toUpload.Count)] $rel" -ForegroundColor Green
}

# 4) تحقق نهائي: إعادة المقارنة — يجب SAME=الكل
Write-Host "`n=== التحقق النهائي ===" -ForegroundColor Cyan
$summary = & $plink -batch -pw $pw $host_ 'bash /tmp/dist-cmp-remote.sh'
$summary | Write-Output
if ($LASTEXITCODE -ne 0 -or $summary -notcontains "SAME=$($lines.Count)" -or $summary -notcontains 'MISSING=0' -or $summary -notcontains 'DIFF=0') {
    throw 'Remote MD5 verification failed'
}
& node (Join-Path $PSScriptRoot 'ops/release-gate.mjs') postdeploy
if ($LASTEXITCODE -ne 0) { throw 'Post-deployment checks failed. See _archive/data/release.' }
} finally {
    & $plink -batch -pw $pw $host_ 'rmdir /home/muslim/.inftele-dist-lock'
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Check deployment lock' }
}
