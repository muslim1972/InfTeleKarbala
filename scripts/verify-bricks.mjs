#!/usr/bin/env node
// OPS-03 — محرك الإنفاذ الحتمي لإطار B.R.I.C.K (The Deterministic Sentinel Engine). بلا اعتماديات خارجية.
// الاستخدام:
//   node scripts/verify-bricks.mjs              فحص الخوارزميات (يفشل بكود 1 عند أي انتهاك)
//   node scripts/verify-bricks.mjs --snapshot   تسجيل بصمات الأنوية الحالية كمرجع معتمد (bricks/fingerprints.json)
// الأخطاء (تُفشل الفحص): ملف مملوك مفقود، ملكية مزدوجة، عقد مُعلن مفقود، ملف كان في البصمات واختفى.
// التحذيرات: قواعد R# بلا اختبار T# يذكرها، ملفات تغيّرت عن البصمة.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const REG = path.join(ROOT, 'bricks', 'registry.json');
const FP = path.join(ROOT, 'bricks', 'fingerprints.json');
const SCAN_DIRS = ['src'];
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

const walk = (dir) => {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
};
const sha = (p, legacy=false) => {
  const hash = crypto.createHash(legacy ? 'sha1' : 'sha256').update(fs.readFileSync(p)).digest('hex');
  return legacy ? hash.slice(0,12) : hash;
};

const reg = JSON.parse(fs.readFileSync(REG, 'utf8').replace(/^\uFEFF/, '')); // تحمّل BOM من PowerShell 5.1
const errors = [], warns = [];
const owner = new Map(); // file -> brick id

const ids = new Set();
const dbOwner = new Map();
for (const b of reg.bricks) {
  if (!b.id || ids.has(b.id)) errors.push('Duplicate/missing kernel ID: '+b.id);
  ids.add(b.id);
  for (const field of ['db','tables','buckets','edge']) for (const obj of b[field] || []) {
    const key = field+':'+obj;
    if (dbOwner.has(key)) errors.push('Duplicate '+key+' in '+dbOwner.get(key)+' and '+b.id);
    dbOwner.set(key,b.id);
  }
  for (const o of b.owns || []) {
    const abs = path.join(ROOT, o);
    if (!abs.startsWith(ROOT + path.sep)) { errors.push('Invalid owner path '+o); continue; }
    if (!fs.existsSync(abs)) { errors.push(`[${b.id}] ملف/مجلد مملوك مفقود: ${o}`); continue; }
    const files = fs.statSync(abs).isDirectory() ? walk(abs) : [abs];
    for (const f of files) {
      const r = rel(f);
      if (owner.has(r) && owner.get(r) !== b.id) errors.push(`ملكية مزدوجة: ${r} ← ${owner.get(r)} و ${b.id}`);
      else owner.set(r, b.id);
    }
  }
  if (b.contract) {
    const c = path.join(ROOT, b.contract);
    if (!fs.existsSync(c)) { errors.push(`[${b.id}] العقد مفقود: ${b.contract}`); continue; }
    const txt = fs.readFileSync(c, 'utf8');
    const rules = [...new Set([...txt.matchAll(/\*\*(R\d+)\*\*/g)].map((m) => m[1]))];
    const testRows = txt.split('\n').filter((l) => /^\|\s*T\d+\s*\|/.test(l) || /\*\*T\d+\*\*/.test(l)).join('\n'); // صف جدول T# أو سطر **T#**
    const untested = rules.filter((r) => !new RegExp(`\\b${r}\\b`).test(testRows));
    if (untested.length) warns.push(`[${b.id}] قواعد بلا اختبار يذكرها (${untested.length}/${rules.length}): ${untested.join(', ')}`);
  }
}

// تغطية: كل ملف في src يجب أن يُنسب لنواة معمارية
const all = SCAN_DIRS.flatMap((d) => walk(path.join(ROOT, d))).map(rel);
const orphans = all.filter((f) => !owner.has(f));
const coverage = all.length ? Math.round(((all.length - orphans.length) / all.length) * 100) : 100;
orphans.forEach((f) => errors.push(`غير منسوب لنواة معمارية: ${f}`));

// البصمات
const snapshot = process.argv.includes('--snapshot');
const strict = process.argv.includes('--strict');
if (fs.existsSync(FP)) {
  const snap = JSON.parse(fs.readFileSync(FP, 'utf8')).files;
  let changed = 0;
  for (const [f, { brick, sha: h }] of Object.entries(snap)) {
    const abs = path.join(ROOT, f);
    if (!fs.existsSync(abs)) errors.push(`[${brick}] فُقد ملف كان مسجلاً: ${f}  ← استرجاع: git checkout <tag> -- "${f}"`);
    else if (sha(abs,h.length===12) !== h || owner.get(f)!==brick) changed++;
  }
  const added = [...owner.keys()].filter(f => !Object.hasOwn(snap,f));
  if (added.length) (strict && !snapshot ? errors : warns).push('Files awaiting first fingerprint: '+added.length);
  if (changed) (strict && !snapshot ? errors : warns).push(`ملفات تغيّرت عن آخر بصمة: ${changed} (طبيعي أثناء التطوير؛ حدّث بـ --snapshot بعد الاعتماد)`);
}

if (!fs.existsSync(FP) && !snapshot) errors.push('Missing fingerprint baseline');
// قاعدة البيانات (--db): مقارنة المسجّل مع الخادم الفعلي
const dbObjs = { F: 'db', T: 'tables', B: 'buckets' };
const dbStats = {};
const planned = process.argv.includes('--before-d196');
if (planned && (snapshot || !process.argv.includes('--db'))) errors.push('--before-d196 requires --db without --snapshot');
const pending = new Set(['db:password_gate','db:password_request_guard','db:invalidate_password_assessment',
  'db:security_stats','db:supervisor_mfa_state','db:finish_supervisor_enrollment',
  'db:app_session_window','db:app_cookie_window','tables:app_session_presence',
  'tables:password_assessments','tables:password_rollout_sessions']);
if (planned) console.log('D196 preflight ONLY. Eleven planned DB objects must all be absent.');
if (process.argv.includes('--db')) {
  const { execFileSync } = await import('node:child_process');
  const putty = 'C:\\Program Files\\PuTTY';
  let pw = process.env.VPS_PW;
  if (!pw) { try { pw = execFileSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('VPS_PW','User')"], { encoding: 'utf8' }).trim(); } catch {} }
  if (!pw) throw new Error('VPS_PW غير مضبوط (setx VPS_PW ...)');
  const host = 'muslim@10.56.3.3';
  try {
    const sql = fs.readFileSync(path.join(ROOT,'scripts/ops/db-inventory.sql'),'utf8').replaceAll('\r','');
    const out = execFileSync(path.join(putty,'plink.exe'), ['-batch','-pw',pw,host,
      'docker exec -i supabase-db psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt'],
      {input:'BEGIN READ ONLY;\n'+sql+'\nROLLBACK;\n',encoding:'utf8',timeout:30000,stdio:['pipe','pipe','pipe']});
    if (!out.split(/\r?\n/).includes('CONTROL|0|0')) errors.push('Missing or failing RLS/private bucket controls');
    if (!out.split(/\r?\n/).includes('SCHEDULE_LINKS|0|1')) errors.push('[BE-ATT-01] D255: missing schedule parents or inactive/unverified schedule FK');
    if (!out.split(/\r?\n/).includes('RPC_GUARD|0|0')) errors.push('Failing catalog-wide RPC lockdown guard (unexpected anon DEFINER or exposed internal RPC)');
    if (!out.split(/\r?\n/).includes('RPC_DEFAULTS|0')) errors.push('D218 missing or unsafe RPC execution defaults');
    if (!out.split(/\r?\n/).includes('PRE_REQUEST_HOOK|0')) errors.push('D219 PostgREST pgrst.db_pre_request hook missing anon/authenticated EXECUTE privilege');
    const live = { F: new Set(), T: new Set(), B: new Set() };
    const funcMeta = new Map(); // funcName -> { owner, isSecDef }
    out.split(/\r?\n/).forEach((l) => {
      const m = l.match(/^([FTB])\|(.+)$/);
      if (m) live[m[1]].add(m[2].trim());
      const fo = l.match(/^FO\|([^|]+)\|([^|]+)\|([tf])$/);
      if (fo) funcMeta.set(fo[1].trim(), { owner: fo[2].trim(), isSecDef: fo[3] === 't' });
    });
    // B.R.I.C.K v2.0: تدقيق ملكية الدوال السيادية DEFINER
    for (const [fn, meta] of funcMeta) {
      if (meta.isSecDef && meta.owner !== 'supabase_admin') {
        warns.push(`[سيادة غير مطابقة v2.0] الدالة DEFINER: ${fn} مملوكة لـ ${meta.owner} بدلاً من supabase_admin`);
      }
    }
    for (const [k, field] of Object.entries(dbObjs)) {
      const declared = new Map();
      reg.bricks.forEach((b) => (b[field] || []).forEach((n) => {
        if (declared.has(n)) errors.push(`ملكية مزدوجة (${field}): ${n} ← ${declared.get(n)} و ${b.id}`);
        declared.set(n, b.id);
      }));
      for (const [n, id] of declared) {
        if (planned && pending.delete(field+':'+n)) {
          if (live[k].has(n)) errors.push('Unexpected partial/previous migration: '+n);
        } else if (!live[k].has(n)) errors.push(`[${id}] مفقود على الخادم (${field}): ${n}`);
      }
      const unowned = [...live[k]].filter((n) => !declared.has(n));
      unowned.forEach((n) => errors.push(`غير منسوب لنواة معمارية (${field}): ${n}`));
      dbStats[field] = `${live[k].size - unowned.length}/${live[k].size}`;
    }
    if (planned && pending.size) errors.push('Unregistered pending DB objects');
  } catch (e) { errors.push(`تعذّر فحص قاعدة البيانات: ${e.status ?? 'SSH/SQL'}`); }
}

// B.R.I.C.K v0.4 / v4.0: فحص المناعة السيادية من تسريب الأسرار وبيانات الاعتماد (المسلمة 7)
const SECRET_PATTERNS = [
  { name: 'Supabase Service Key (sb_secret_*)', regex: /sb_secret_[a-zA-Z0-9_\-]{16,}/ },
  { name: 'GitHub Token (ghp_*)', regex: /ghp_[a-zA-Z0-9]{36}/ },
  { name: 'AWS Access Key (AKIA*)', regex: /AKIA[0-9A-Z]{16}/ },
  { name: 'Private Key Block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/ },
];

const auditDirs = ['src', 'scripts', '_archive'];
for (const d of auditDirs) {
  const absDir = path.join(ROOT, d);
  if (!fs.existsSync(absDir)) continue;
  const files = fs.statSync(absDir).isDirectory() ? walk(absDir) : [absDir];
  for (const f of files) {
    try {
      const stat = fs.statSync(f);
      if (stat.size > 2 * 1024 * 1024) continue;
      const content = fs.readFileSync(f, 'utf8');
      for (const { name, regex } of SECRET_PATTERNS) {
        if (regex.test(content)) {
          errors.push(`[المسلمة 7 تسريب سري] ${rel(f)} يحتوي على ${name}`);
        }
      }
    } catch { errors.push('Unreadable file: '+rel(f)); }
  }
}

// التقرير
const byStatus = reg.bricks.reduce((a, b) => ((a[b.status] = (a[b.status] || 0) + 1), a), {});
console.log(`\n=== محرك الإنفاذ الحتمي لإطار B.R.I.C.K (OPS-03) ===`);
console.log(`الأنوية المعمارية: ${reg.bricks.length}  ${Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join('  ')}`);
console.log(`تغطية src: ${coverage}% (${all.length - orphans.length}/${all.length})`);
if (Object.keys(dbStats).length) console.log(`تغطية DB: ${Object.entries(dbStats).map(([k, v]) => `${k}=${v}`).join('  ')}`);
if (warns.length) { console.log(`\nتحذيرات (${warns.length}):`); warns.slice(0, 40).forEach((w) => console.log('  ⚠ ' + w)); if (warns.length > 40) console.log(`  … و${warns.length - 40} أخرى`); }
if (errors.length) { console.log(`\nأخطاء (${errors.length}):`); errors.forEach((e) => console.log('  ✗ ' + e)); console.log('\n✗ الفحص فشل'); process.exit(1); }
if (snapshot) {
  const files = Object.fromEntries([...owner].sort().map(([f,brick])=>[f,{brick,sha:sha(path.join(ROOT,f))}]));
  const tmp=FP+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify({created:new Date().toISOString(),algorithm:'sha256',files},null,1)+'\n',{flag:'wx'});
  fs.renameSync(tmp,FP);
  console.log('SHA-256 fingerprints: '+owner.size);
}
console.log('\n✓ الفحص ناجح');
