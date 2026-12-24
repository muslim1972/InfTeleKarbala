import fs from 'node:fs'; import {pathToFileURL} from 'node:url';
const R='D:/InfTeleKarbala/'; const {PGlite}=await import(pathToFileURL(R+'node_modules/@electric-sql/pglite/dist/index.js'));
export const O=R+'_archive/tests/d272-roster-sql/', T=R+'_archive/tests/d273-regular-leave/', M=R+'supabase/migrations/';
export const rd=f=>fs.readFileSync(f,'utf8').replaceAll('\r','').split('\n').filter(l=>!l.startsWith('\\')).join('\n');
export async function boot({d273=true}={}){
  const db=new PGlite(); let step='';
  const run=async(n,s)=>{step=n;try{await db.exec(s)}catch(e){console.log('LOAD FAIL',n,e.message,e.where??'');process.exit(1)}};
  for(const f of [O+'stub.sql',O+'base.sql',M+'20261225010000_d272_roster_time_off.sql',M+'20261225020000_d272_morning_fixes.sql',O+'seed.sql',T+'stub.sql',T+'live.sql'])await run(f,rd(f));
  // المشغلات الحية كما هي على الخادم (عدا التدقيق والإيصال وحراسات خارج النطاق)
  const trg=fs.readFileSync(R+'_archive/diagnostics/d273-probe2_out.txt','utf8').split(/\r?\n/).filter(l=>/^(leave_requests|attendance_records)\|/.test(l)&&/CREATE TRIGGER/.test(l)).map(l=>l.split('|'))
    .filter(p=>!/audit_|receipt|d225|d246|deceased/.test(p[1]));
  for(const p of trg)await run('trg '+p[1],`drop trigger if exists ${p[1]} on ${p[0]}; ${p.slice(3).join('|')};`);
  await run('owners',`grant usage on schema public to authenticated,anon; grant select,insert,update,delete on leave_requests,system_notifications to authenticated;
    create policy a on leave_requests to authenticated using(true) with check(true);`);
  if(d273)await run('D273',rd(M+'20261225030000_d273_regular_leave.sql'));
  return db;
}
