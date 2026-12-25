// يولّد فحصاً للقراءة فقط: هل كل نص سيُستبدل موجود في الدالة الحية؟
import {boot} from './base.mjs'; import {rd,M} from '../d273-regular-leave/base.mjs'; import fs from 'node:fs';
const db=await boot({d279:false});await db.exec('create table public.chk(i serial,fn text,old text)');
const s=rd(M+'20261225080000_d279_leave_execution.sql').replace(/create or replace function pg_temp\.d279[\s\S]*?end \$f\$;/,"create or replace function pg_temp.d279(p_fn regprocedure,p_old text,p_new text) returns void language sql as $f$ insert into public.chk(fn,old) values(p_fn::text,p_old) $f$;");
const a=s.indexOf('create or replace function pg_temp.d279'),b=s.indexOf('-- ── 10.');await db.exec(s.slice(a,b));
const r=(await db.query('select fn,old from chk order by i')).rows;const j=JSON.stringify(r).replaceAll("'","''");
fs.writeFileSync('_archive/diagnostics/d279-livecheck.sql',`begin transaction read only; select x->>'fn', (length(f)-length(replace(f,x->>'old','')))/length(x->>'old') as hits, left(x->>'old',50) from jsonb_array_elements('${j}'::jsonb) x, lateral (select replace(pg_get_functiondef((x->>'fn')::regprocedure),E'\\r','') f) q order by 2; rollback;`);
console.log(r.length);process.exit(0)
