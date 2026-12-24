// اختبارات D272 القائمة تُعاد فوق D273؛ الفرق الوحيد المتوقع: البديل صار اختيارياً
import {boot,rd,O} from './base.mjs';
for(const d273 of [false,true])for(const f of ['t0','t1','t2','t4','t5']){
  const db=await boot({d273}); const n=[]; let t=rd(O+f+'.sql');
  t=t.replace(/ r:=tof_roster_submit\([^;]*null\); perform ok\(not[^;]*بلا بديل مرفوض[^;]*;/,'');
  try{await db.exec(t,{onNotice:x=>n.push(x.message)});console.log(d273?'D273':'D272',f,'ok',n.filter(x=>x.startsWith('ok')).length)}
  catch(e){console.log(d273?'D273':'D272',f,'FAIL after',n.filter(x=>x.startsWith('ok')).length,e.message)}
}
process.exit(0)
