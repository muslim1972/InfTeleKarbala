import { createHash, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const local = [
  'rpc.defaults',
  'lifetime.initial','lifetime.open','lifetime.newView','lifetime.closed','lifetime.untrusted',
  'notice.scope','notice.verified','notice.boundary','notice.clock','notice.session','notice.newLogin','policy.parity','session.rollout','session.unknown',
  'password.weak','mfa.required','report.totals','report.region','report.role',
  'password.reject','password.rotate','session.revoked','session.restore','policy.privileges',
  'rls.assessments','rls.rollout','attendance.owner','profile.fields','role.guard',
  'dept.cleanup','dept.preserve','decision.errors','decision.missing','decision.duplicates','decision.signature','decision.scope','decision.expiry','privacy.session'
];
export const required = [
  ...Array.from({length:7},(_,i)=>'SEC-0'+(i+1)),
  ...Array.from({length:26},(_,i)=>'C'+(i+1)),
  ...Array.from({length:24},(_,i)=>'OPS04-'+String(i+1).padStart(2,'0'))
];
export function decide(expected, rows) {
  if (!Array.isArray(rows) || !expected.length || new Set(expected).size !== expected.length)
    throw Error('Invalid test plan');
  const problems = [];
  let passed = 0;
  for (const id of expected) {
    const matches = rows.filter(r => r?.id === id);
    const status = matches.length === 0 ? 'NOT TESTED' : matches.length !== 1 ? 'ERROR' :
      ['PASS','FAIL','ERROR','INCONCLUSIVE','NOT TESTED'].includes(matches[0].status) ? matches[0].status : 'ERROR';
    if (status === 'PASS') passed++;
    else problems.push({id,status});
  }
  if (rows.some(row => !expected.includes(row?.id))) problems.push({id:'unknown ID',status:'ERROR'});
  return {passed,total:expected.length,problems,ok:problems.length===0};
}

// Hash actual inputs, including uncommitted source. No user data, .env or evidence files.
export function candidate() {
  const hash=createHash('sha256');
  function add(p) {
    const st=fs.lstatSync(p);
    if (st.isSymbolicLink()) throw Error('Unexpected link in candidate');
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p).sort()) add(path.join(p,name));
    } else if (st.isFile()) {
      hash.update(JSON.stringify([p.replaceAll('\\','/'),createHash('sha256').update(fs.readFileSync(p)).digest('hex')]));
    }
  }
  for (const p of ['src','public','supabase/migrations','supabase/functions','scripts/ops/security',
    'scripts/verify-cyber-attacks.mjs','scripts/verify-bricks.mjs','scripts/verify-traffic-governance.mjs',
    'bricks/registry.json','.githooks','scripts/ops/release-gate.mjs','scripts/deploy-dist.ps1','scripts/ops/db-inventory.sql','package.json','package-lock.json','index.html','vite.config.ts']) add(p);
  return hash.digest('hex');
}

// Only a separately held reviewer key may attest to the external checks.
export function attestation(raw, signature, key, digest, now=Date.now()) {
  if (key.asymmetricKeyType!=='ed25519' || !verify(null,raw,key,signature)) throw Error('Invalid evidence signature');
  const report=JSON.parse(raw);
  const ts=Date.parse(report.reviewedAt);
  if (report.schema!==1 || report.candidate!==digest || report.scope!=='InfTeleKarbala' ||
      !Number.isFinite(ts) || ts>now || now-ts>7*86400000) throw Error('Stale or mismatched evidence');
  if (!Array.isArray(report.results) || report.results.some(row =>
    !/^[a-f0-9]{64}$/.test(row.evidenceSha256) || typeof row.environment!=='string' ||
    !row.environment.trim() || !row.expected?.trim() || !row.actual?.trim())) throw Error('Incomplete evidence');
  return decide(required,report.results);
}
