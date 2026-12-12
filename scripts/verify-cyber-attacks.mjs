#!/usr/bin/env node
// OPS-04 / D200. No attack traffic. Local checks block release. External attestation is reported separately.
import { spawnSync } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { local, required, candidate, decide, attestation } from './ops/security/verdict.mjs';

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const flags=process.argv.slice(2);
if (flags.length>1 || (flags.length && flags[0]!=='--sandbox')) throw Error('Supported option: --sandbox');
const sandbox=flags.includes('--sandbox');
const digest=candidate();
const started=new Date().toISOString();
const controls=JSON.parse(fs.readFileSync('scripts/ops/security/controls.json','utf8'));
if (Object.keys(controls).length!==required.length || required.some(id=>!controls[id])) throw Error('Review catalog mismatch');
const child=spawnSync(process.execPath,[
  '--permission',
  ...['scripts/ops/security','node_modules/@electric-sql','supabase/migrations',
    'src/utils/passwordPolicy.ts','src/components/auth/supervision.ts','src/context/AuthContext.tsx','src/utils/offlineReadCache.ts','package.json']
    .map(f=>'--allow-fs-read='+path.resolve(f)),
  'scripts/ops/security/sandbox.mjs'
],{cwd:process.cwd(),encoding:'utf8',timeout:60000,
  env:{SystemRoot:process.env.SystemRoot || '',TZ:'UTC',NODE_NO_WARNINGS:'1'}});
let results=[], error;
try {
  if (![0,1].includes(child.status) || child.error) throw Error('Sandbox runtime error');
  results=JSON.parse(child.stdout).results;
  if (child.status===1) error='ERROR: sandbox check failed';
  if (!Array.isArray(results)) throw Error('Malformed evidence');
} catch {
  results=[];
  error='ERROR: sandbox execution incomplete';
}
const summary=decide(local,results);
let review=decide(required,[]);
let reason='NOT TESTED: signed review missing';
if (!sandbox && process.env.OPS04_REVIEW && process.env.OPS04_REVIEW_KEY) {
  try {
    const file=process.env.OPS04_REVIEW;
    review=attestation(fs.readFileSync(file),fs.readFileSync(file+'.sig'),
      createPublicKey(fs.readFileSync(process.env.OPS04_REVIEW_KEY)),digest);
    reason=review.ok?'PASS':'INCONCLUSIVE: review incomplete';
  } catch { reason='ERROR: invalid signature, scope, date, candidate or evidence'; }
}
if (candidate()!==digest) error='ERROR: candidate changed';
// D201: independent assessment is reported separately by the owner.
const ok=summary.ok && !error && !review.problems.some(row => row.status==='FAIL');
const report={schema:1,scope:sandbox?'sandbox':'release',started,finished:new Date().toISOString(),
  candidate:digest,results,summary,error,review:sandbox?undefined:{...review,reason},ok};
const output='_archive/data/ops04';
fs.mkdirSync(output,{recursive:true});
const dest=output+'/'+started.replace(/[:.]/g,'-')+'-'+process.pid+'.json';
fs.writeFileSync(dest,JSON.stringify(report,null,2),{flag:'wx',mode:0o600});
if (!sandbox && !review.ok) {
  const template={schema:1,scope:'InfTeleKarbala',candidate:digest,reviewedAt:null,
    results:required.map(id=>({id,control:controls[id],environment:'',expected:'',actual:'',status:'NOT TESTED',evidenceSha256:''}))};
  const name=dest.replace('.json','.review-template.json');
  fs.writeFileSync(name,JSON.stringify(template,null,2),{flag:'wx',mode:0o600});
  console.log('Review template:',name);
}
console.log('OPS-04 | SHA-256',digest);
console.log('Sandbox:',summary.passed+'/'+summary.total,'| synthetic data, stubbed Auth, static contracts included');
if (error) console.error(error);
for(const item of summary.problems) console.error(item.id,item.status);
if(!sandbox) console.log('Independent controls:',review.passed+'/'+review.total,reason);
console.log(dest);
console.log(ok ? (sandbox?'SANDBOX PASS ONLY — no release approval':'OPS-04 LOCAL PASS — independent review tracked separately') : 'RELEASE BLOCKED');
process.exitCode=ok?0:1;
