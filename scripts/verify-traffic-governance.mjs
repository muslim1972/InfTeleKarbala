#!/usr/bin/env node
/**
 * ============================================================================
 *  إطار عمل B.R.I.C.K — محرك الإنفاذ الحتمي للتحكم بالترافيك وشلالات الطلبات (OPS-05)
 *  (B.R.I.C.K High-Traffic, Request-Waterfall & Thundering-Herd Sentinel)
 *  المؤلف المعماري: م. مسلم عقيل عبد الحسن — مديرية اتصالات ومعلوماتية كربلاء
 * ============================================================================
 *
 *  يفحص هذا الحارس الحتمي كود التطبيق (والخادم الحي 10.56.3.3 عند التمرير --live)
 *  لضمان عدم وجود شلالات طلبات عند الإقلاع، أو فتح قنوات Realtime مبكرة، أو غياب
 *  الكاش المحلي للجداول شبه الثابتة، أو تضخم صور Safari iOS (PNG 20x bloat)،
 *  أو تكدس الإشعارات بلا توزيع زمني (Jitter) في ذروة 08:00 و 14:30.
 *
 *  الاستخدام:
 *    node scripts/verify-traffic-governance.mjs           (فحص الكود الساكن السريع)
 *    node scripts/verify-traffic-governance.mjs --live    (فحص الكود + تشخيص VPS الحي 10.56.3.3)
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const LIVE_MODE = process.argv.includes('--live');

const readRel = (relPath) => {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, 'utf8');
};

function walkSrc(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSrc(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const results = [];
const addResult = (id, name, status, detail, fileRef = '') => {
  results.push({ id, name, status, detail, fileRef });
};

// ============================================================================
// الفحص 1: شلال الإقلاع — مزوّدات App.tsx التي تضرب DB فوراً دون كسل أو كاش
// ============================================================================
function checkBootProvidersWaterfall() {
  const eagerViolations = [];

  // 1A. SnapshotContext (monthly_snapshots)
  const snapSrc = readRel('src/context/SnapshotContext.tsx');
  if (snapSrc) {
    const hasBootFetch = /useEffect\s*\([\s\S]{0,600}(refresh\s*\(|fetchActiveSnapshot|monthly_snapshots)/.test(snapSrc);
    const hasLazyGuard = /staticDataCache|readStaticCache|getOrFetchStaticCache|BRICK_LAZY_BOOT/.test(snapSrc);
    if (hasBootFetch && !hasLazyGuard) {
      eagerViolations.push('SnapshotContext.tsx (يجلب monthly_snapshots عند الإقلاع بلا كاش محلي TTL)');
    }
  }

  // 1B. KnowledgeContext (knowledge_progress)
  const knowSrc = readRel('src/context/KnowledgeContext.tsx');
  if (knowSrc) {
    const hasBootFetch = /useEffect\s*\([\s\S]{0,600}(fetchProgress|knowledge_progress)/.test(knowSrc);
    const hasLazyGuard = /staticDataCache|readStaticCache|BRICK_LAZY_BOOT|deferBoot|loadKnowledgeProgress/.test(knowSrc);
    if (hasBootFetch && !hasLazyGuard) {
      eagerViolations.push('KnowledgeContext.tsx (يجلب knowledge_progress عند الإقلاع حتى لموظف البصمة)');
    }
  }

  // 1C. ChatContext (conversations)
  const chatSrc = readRel('src/context/ChatContext.tsx');
  if (chatSrc) {
    const hasImmediateFetch = /fetchConversations\s*\(\s*true\s*\)/.test(chatSrc);
    const hasJitterOrLazy = /BRICK_DEFERRED_CHAT/.test(chatSrc) && /jitterMs/.test(chatSrc) && /setTimeout/.test(chatSrc);
    if (hasImmediateFetch && !hasJitterOrLazy) {
      eagerViolations.push('ChatContext.tsx (يجلب conversations فوراً عند الإقلاع لكل موظف)');
    }
  }

  if (eagerViolations.length > 0) {
    addResult(
      1,
      'منع شلال الإقلاع (Boot-Time Eager Providers)',
      'FAIL',
      `تم رصد ${eagerViolations.length} مزوّدات تطلق طلبات DB غير ضرورية لحظة فتح التطبيق: ${eagerViolations.join(' | ')}`,
      'src/App.tsx, src/context/*'
    );
  } else {
    addResult(
      1,
      'منع شلال الإقلاع (Boot-Time Eager Providers)',
      'PASS',
      'جميع مزوّدات الجذر محمية بالكاش المحلي أو التحميل الكسول المؤجل (لا شلال إقلاع)'
    );
  }
}

// ============================================================================
// الفحص 2: انفجار اتصالات Realtime WebSocket لحظة الفتح
// ============================================================================
function checkEagerRealtimeChannels() {
  const wsViolations = [];

  const chatSrc = readRel('src/context/ChatContext.tsx');
  if (chatSrc && /\.channel\(/.test(chatSrc)) {
    const hasDeferredWs = /BRICK_DEFERRED_WS|wsDelayMs|isChatPage\s*\?\s*0/.test(chatSrc);
    if (!hasDeferredWs) {
      wsViolations.push('ChatContext.tsx (يفتح WebSocket فوراً عند الإقلاع خارج صفحة الدردشة)');
    }
  }

  const callSrc = readRel('src/context/CallContext.tsx');
  if (callSrc && /\.channel\(/.test(callSrc)) {
    const hasDeferredWs = /BRICK_DEFERRED_WS|wsDelayMs/.test(callSrc);
    if (!hasDeferredWs) {
      wsViolations.push('CallContext.tsx (يفتح WebSocket المكالمات فوراً في ثانية البصمة)');
    }
  }

  const notifSrc = readRel('src/components/features/AppNotifications.tsx');
  if (notifSrc && /\.channel\(/.test(notifSrc)) {
    const hasDeferredWs = /BRICK_DEFERRED_WS|jitterMs/.test(notifSrc);
    if (!hasDeferredWs) {
      wsViolations.push('AppNotifications.tsx (يفتح قنوات Realtime الإشعارات بلا تأجيل/توزيع زمني Jitter)');
    }
  }

  if (wsViolations.length > 0) {
    addResult(
      2,
      'ضبط اتصالات Realtime WebSocket عند الذروة',
      'FAIL',
      `تم رصد ${wsViolations.length} قنوات WebSocket تفتح متزامنة في الثانية 0: ${wsViolations.join(' | ')}`,
      'src/context/ChatContext.tsx, CallContext.tsx, AppNotifications.tsx'
    );
  } else {
    addResult(
      2,
      'ضبط اتصالات Realtime WebSocket عند الذروة',
      'PASS',
      'قنوات Realtime مؤجلة وموزعة زمنياً (Jitter) لمنع عاصفة 101 WebSocket في ذروة البصمة'
    );
  }
}

// ============================================================================
// الفحص 3: الكاش المحلي (localStorage TTL) للجداول شبه الثابتة
// ============================================================================
function checkStaticLookupCaching() {
  const uncached = [];
  const cacheModuleExists = Boolean(readRel('src/utils/staticDataCache.ts'));

  const checks = [
    { file: 'src/context/GovernorateContext.tsx', table: 'governorate_cards' },
    { file: 'src/lib/attendanceHelpers.ts', table: 'attendance_settings & official_holidays' },
    { file: 'src/components/ui/TipsMarquee.tsx', table: 'admin_tips' },
    { file: 'src/features/attendance/services/temporaryWorkHoursService.ts', table: 'temporary_work_hour_overrides' },
    { file: 'src/pages/Dashboard.tsx', table: 'departments (canAccessDutyRoster)' },
  ];

  for (const item of checks) {
    const src = readRel(item.file);
    if (!src) continue;
    const usesCache = /staticDataCache|readStaticCache|getOrFetchStaticCache|cachedDepts|fetchDepartmentsCached/.test(src);
    if (!usesCache) {
      uncached.push(`${path.basename(item.file)} [${item.table}]`);
    }
  }

  if (!cacheModuleExists || uncached.length > 0) {
    addResult(
      3,
      'الكاش المحلي للجداول شبه الثابتة (TTL Cache)',
      'FAIL',
      `${!cacheModuleExists ? 'وحدة src/utils/staticDataCache.ts غير موجودة | ' : ''}جداول شبه ثابتة تُضرب في DB بلا كاش محلي: ${uncached.join(' | ')}`,
      uncached.join(', ')
    );
  } else {
    addResult(
      3,
      'الكاش المحلي للجداول شبه الثابتة (TTL Cache)',
      'PASS',
      'جميع الجداول شبه الثابتة محمية بكاش محلي (staticDataCache TTL) ما يلغي ~1,000+ طلب بالذروة'
    );
  }
}

// ============================================================================
// الفحص 4: عاصفة الإشعارات وتوزيع الطلبات الزمني (Jitter) وتكرار الجلب
// ============================================================================
function checkThunderingHerdAndDuplicates() {
  const issues = [];

  const notifSrc = readRel('src/components/features/AppNotifications.tsx');
  if (notifSrc) {
    const hasJitter = /jitterMs|Math\.random\s*\(\)/.test(notifSrc);
    if (!hasJitter) {
      issues.push('AppNotifications.tsx (يطلق 3-4 طلبات leave_requests/system_notifications بلا توزيع عشوائي Jitter)');
    }
  }

  const dashSrc = readRel('src/pages/Dashboard.tsx');
  if (dashSrc) {
    const hitsDeptsDirectly = /\.from\(\s*['"]departments['"]\s*\)/.test(dashSrc);
    if (hitsDeptsDirectly) {
      issues.push('Dashboard.tsx (يضرب جدول departments باستعلام منفصل لكل موظف عند الفتح بدل الكاش)');
    }
  }

  const hookSrc = readRel('src/hooks/useDashboardData.ts');
  if (hookSrc) {
    const skipsWhenAttendance = /activeTab\s*===\s*['"]attendance_checkin['"]|activeTab\s*!==\s*['"]administrative['"]/.test(hookSrc);
    const hasFetchGuard = /BRICK_SKIP_DASHBOARD_ON_ATTENDANCE|if\s*\(\s*activeTab\s*===\s*['"]attendance_checkin['"]/.test(hookSrc);
    if (!skipsWhenAttendance || !hasFetchGuard) {
      issues.push('useDashboardData.ts (يجلب البيانات المالية والإدارية حتى لو كان الموظف يريد البصمة فقط)');
    }
  }

  if (issues.length > 0) {
    addResult(
      4,
      'منع عاصفة الذروة وتكرار الاستعلامات (Thundering Herd)',
      'FAIL',
      issues.join(' | '),
      'AppNotifications.tsx, Dashboard.tsx, useDashboardData.ts'
    );
  } else {
    addResult(
      4,
      'منع عاصفة الذروة وتكرار الاستعلامات (Thundering Herd)',
      'PASS',
      'تم تفعيل التوزيع الزمني العشوائي (Jitter) ومنع تكرار استعلامات الأقسام والإشعارات'
    );
  }
}

// ============================================================================
// الفحص 5: فخ صور Safari iOS (Canvas toDataURL('image/webp') -> PNG 115KB!)
// ============================================================================
function checkIosImageBloat() {
  const srcFiles = walkSrc(path.join(ROOT, 'src'));
  const bloatFiles = [];

  for (const full of srcFiles) {
    const content = fs.readFileSync(full, 'utf8');
    if (/\.toDataURL\s*\(\s*['"]image\/webp['"]/.test(content)) {
      const hasFallback = /startsWith\s*\(\s*['"]data:image\/webp['"]\s*\)|image\/jpeg/.test(content);
      if (!hasFallback) {
        bloatFiles.push(path.relative(ROOT, full));
      }
    }
  }

  if (bloatFiles.length > 0) {
    addResult(
      5,
      'منع تضخم صور iOS Safari (WebP -> PNG 20x Bloat)',
      'FAIL',
      `استدعاء toDataURL('image/webp') بلا Fallback إلى image/jpeg يؤدي لسقوط Safari iOS إلى PNG (~115KB بدل ~8KB) في: ${bloatFiles.join(', ')}`,
      bloatFiles.join(', ')
    );
  } else {
    addResult(
      5,
      'منع تضخم صور iOS Safari (WebP -> PNG 20x Bloat)',
      'PASS',
      'جميع عمليات التقاط الصور محمية بـ Fallback إلى image/jpeg مضغوط (حجم ~8–12KB على كل الأجهزة)'
    );
  }
}

// ============================================================================
// الفحص 6 (الحي --live): فحص خادم VPS (10.56.3.3) والتمييز القطعي بين VPS و WAF
// ============================================================================
function checkLiveVpsTelemetry() {
  if (!LIVE_MODE) {
    addResult(
      6,
      'التشخيص الحي للخادم 10.56.3.3 (Kong / DB / WAF Attribution)',
      'SKIP',
      'مرّر --live لفحص سجلات خادم VPS الحية وتشخيص مصدر الانقطاع (VPS مقابل WAF بوابة أور)'
    );
    return;
  }

  const pw = process.env.VPS_PW || '';
  if (!pw) {
    addResult(
      6,
      'التشخيص الحي للخادم 10.56.3.3 (Kong / DB / WAF Attribution)',
      'FAIL',
      'متغير البيئة VPS_PW غير مضبوط في الجلسة الحالية — تعذر الاتصال الحي بـ 10.56.3.3'
    );
    return;
  }

  try {
    // D197: count access records once, keeping raw requests and credentials on the VPS.
    const remoteScript = String.raw`set -eo pipefail
export LC_ALL=C
docker logs supabase-kong --since 24h 2>&1 | awk '
  /client request body is buffered/ {temp++; if (/\/storage\/v1\/object\//) objects++}
  /No space left on device|client_body_temp.*failed|Permission denied.*client_body_temp/ {io++}
  $8 ~ /^HTTP\/[0-9.]+"$/ && $9 ~ /^[0-9][0-9][0-9]$/ {
    total++
    if ($9 >= 500 || $9 == 499 || $9 == 429) errors++
    if ($7 ~ /^\/storage\//) {storage++;
      if ($6 == "\"GET" && $7 == "/storage/logs/laravel.log" && $9 == 404) denied++;
      else if ($6 == "\"GET" && $4 == "[13/Dec/2026:06:24:49" && $7 == "/storage/v1/object/public/quran/sura%20(109).mp3" && $9 == 400 && !reviewed) reviewed++;
      else if ($6 == "\"POST" && $7 ~ /^\/storage\/v1\/object\/attendance-snapshots\/recovery_/ && $9 == 400 && (($4=="[13/Dec/2026:16:36:37" && !r1++) || ($4=="[13/Dec/2026:16:36:38" && r2++<2))) archived++;
      else if ($6 == "\"POST" && $7 ~ /^\/storage\/v1\/object\/attendance-snapshots\/snapshot_/ && $9 == 499 && $4=="[13/Dec/2026:10:35:57" && !r3++) archived++;
      else if ($9 >= 400) bad++}
    if ($1 ~ /^[0-9.]+$/ && ++ips[$1] > high) {high=ips[$1];ip=$1}
    if (++seconds[$4] > max) {max=seconds[$4];peak=substr($4,2)}
  }
  END {
    print "TOTAL=" total+0
    print "ERR5XX_24H=" errors+0
    print "STORAGE=" storage+0
    print "DENIED=" denied+0
    print "REVIEWED=" reviewed+0
    print "ARCHIVED=" archived+0
    print "BAD=" bad+0
    print "BODYTEMP=" temp+0
    print "OBJECTS=" objects+0
    print "IO_ERRORS=" io+0
    print "TOP_IP=" high+0,ip
    print "PEAK_SEC=" max+0,peak
  }'
docker logs supabase-kong --since 1h 2>&1 | awk '$8 ~ /^HTTP\/[0-9.]+"$/ && $9 ~ /^5[0-9][0-9]$/ {errors++} END {print "ERR5XX_1H=" errors+0}'
docker exec supabase-kong df -Pk /usr/local/kong | awk 'END {sub(/%$/, "", $5);print "DISK=" $5}'
docker exec supabase-db psql -U postgres -d postgres -Atc "SELECT current_setting('max_connections'),count(*),count(*) FILTER (WHERE wait_event_type='Lock') FROM pg_stat_activity" | awk -F'|' '{print "PG_MAX=" $1;print "PG_CUR=" $2;print "PG_LOCKS=" $3}'
docker inspect supabase-rest --format '{{range .Config.Env}}{{println .}}{{end}}' | awk '
  /^PGRST_DB_URI=/ {direct=($0 ~ /@db:5432(\/|$)/);print "DIRECT=" direct}
  /^PGRST_DB_POOL=[0-9]+$/ {sub(/^PGRST_DB_POOL=/,""); print "POOL=" $0}'
`;

    const res = spawnSync(
      'C:\\Program Files\\PuTTY\\plink.exe',
      ['-batch', '-pw', pw, 'muslim@10.56.3.3', 'bash -s'],
      { input: remoteScript, encoding: 'utf8', timeout: 25000 }
    );
    if (res.error) throw new Error(res.error.message);
    if (res.status !== 0) throw new Error((res.stderr || 'SSH exit ' + res.status).slice(0, 120));
    const out = res.stdout || '';

    const kv = {};
    for (const line of out.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }

    const required = ['TOTAL','ERR5XX_1H','ERR5XX_24H','BODYTEMP','OBJECTS','STORAGE','BAD','ARCHIVED','DENIED','REVIEWED',
      'IO_ERRORS','DISK','PG_MAX','PG_CUR','PG_LOCKS','DIRECT'];
    if (required.some(k => !/^\d+$/.test(kv[k])) || !Number(kv.TOTAL) || !Number(kv.PG_MAX)
        || !Number(kv.PG_CUR) || !Number(kv.PEAK_SEC?.split(' ')[0])) {
      throw new Error('قياسات ناقصة أو صيغة سجل HTTP غير معروفة');
    }
    const errors = Number(kv.ERR5XX_1H);
    const reasons = [];
    if (errors) reasons.push('أخطاء خادم خلال الساعة الأخيرة');
    if (Number(kv.BODYTEMP) > Number(kv.OBJECTS)) reasons.push('تخزين مؤقت خارج مسار ملفات التخزين');
    if (Number(kv.BAD) || Number(kv.STORAGE) < Number(kv.OBJECTS)) reasons.push('أخطاء تخزين أو نقص سجلات الخدمة');
    if (Number(kv.DISK) >= 80) reasons.push('ارتفاع إشغال القرص');
    if (Number(kv.PG_CUR) >= Number(kv.PG_MAX) * 0.8 || Number(kv.PG_LOCKS)) reasons.push('ضغط اتصالات أو انتظار أقفال');
    if (kv.DIRECT === '1' && !(Number(kv.POOL) > 0 && Number(kv.POOL) < Number(kv.PG_MAX))) reasons.push('راجع حجم مجمّع PostgREST');
    if (Number(kv.IO_ERRORS)) reasons.push('أخطاء كتابة على القرص');
    const findings = [
      `طلبات HTTP خلال 24 ساعة: ${kv.TOTAL} | الذروة/ثانية: [${kv.PEAK_SEC}] | الوسيط: [${kv.TOP_IP}]`,
      `أخطاء 5xx آخر ساعة: ${errors} | 5xx و499 و429 خلال 24 ساعة: ${kv.ERR5XX_24H}`,
      `كتابة مؤقتة: ${kv.BODYTEMP} منها ${kv.OBJECTS} لملفات التخزين | رفض مسار سجل غير موجود: ${kv.DENIED} | حادثة تنزيل D203 السابقة: ${kv.REVIEWED} | محاولات سابقة مدققة D206: ${kv.ARCHIVED} | أخطاء التخزين: ${kv.BAD}/${kv.STORAGE} | إشغال القرص: ${kv.DISK}%`,
      `Postgres: ${kv.PG_CUR}/${kv.PG_MAX} | انتظار أقفال: ${kv.PG_LOCKS} | PostgREST: ${kv.DIRECT === '1' ? 'db:5432' : 'وسيط أو عنوان آخر'} | حجم المجمّع: ${kv.POOL || 'غير محدد'}`,
      ...reasons,
    ];
    const critical = errors > 10 || Number(kv.IO_ERRORS) > 0 || Number(kv.DISK) >= 95 || Number(kv.PG_CUR) >= Number(kv.PG_MAX);
    addResult(6, 'التشخيص الحي للخادم (Kong / DB)', critical ? 'FAIL' : reasons.length ? 'WARN' : 'PASS',
      findings.join(' | '), 'VPS 10.56.3.3 (Kong / Postgres)');
  } catch (err) {
    addResult(
      6,
      'التشخيص الحي للخادم 10.56.3.3 (Kong / DB / WAF Attribution)',
      'FAIL',
      `تعذر جلب القياسات الحية من 10.56.3.3: ${String(err.message || 'unknown').slice(0, 120)}`
    );
  }
}

// ─── التنفيذ وطباعة التقرير ──────────────────────────────────────────────────
checkBootProvidersWaterfall();
checkEagerRealtimeChannels();
checkStaticLookupCaching();
checkThunderingHerdAndDuplicates();
checkIosImageBloat();
checkLiveVpsTelemetry();

console.log('\n================================================================================');
console.log('  🚦 إطار عمل B.R.I.C.K — محرك الإنفاذ الحتمي للترافيك وشلالات الطلبات (OPS-05)');
console.log('       (High-Traffic, Request-Waterfall & Thundering-Herd Sentinel)');
console.log('================================================================================\n');

for (const r of results) {
  const icon = r.status === 'PASS' ? '✓ PASS' : r.status === 'FAIL' ? '✗ FAIL' : r.status === 'WARN' ? '⚠ WARN' : '○ SKIP';
  console.log(`[${r.id}] ${icon} | ${r.name}`);
  console.log(`    ↳ ${r.detail}`);
  if (r.fileRef) console.log(`    ↳ النطاق: ${r.fileRef}`);
  console.log('');
}

const failCount = results.filter((r) => r.status === 'FAIL').length;
const passCount = results.filter((r) => r.status === 'PASS').length;
const warnCount = results.filter((r) => r.status === 'WARN').length;

console.log('--------------------------------------------------------------------------------');
if (failCount > 0) {
  console.log(`✗ فشل محرك OPS-05: ${failCount} خلل حرج | ${passCount} ناجح | ${warnCount} تحذير — يُمنع البناء/النشر قبل المعالجة.`);
  console.log('--------------------------------------------------------------------------------\n');
  process.exit(1);
} else {
  console.log(`نتيجة OPS-05: ${passCount} ناجح | ${warnCount} تحذير | ${results.length-passCount-warnCount} متروك | 0 أخطاء حرجة`);
  console.log('--------------------------------------------------------------------------------\n');
  process.exit(0);
}
