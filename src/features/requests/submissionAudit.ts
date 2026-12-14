import { supabase } from '../../lib/supabase';

type Outcome = 'blocked'|'failed'|'uncertain'|'acknowledged';
type Problem = 'required'|'timing'|'schedule'|'manager'|'substitute'|'duration'|'conflict'|'restricted'|'balance'
  |'offline'|'network'|'timeout'|'session'|'permission'|'duplicate'|'limit'|'server'|'rule'|'incomplete'|'reply';
type Owner = { id:string; governorate?:string|null };
type Attempt = { p_employee:string; p_governorate:string; p_ref:string; p_kind:string; p_target:string|null;
  p_time:string; p_outcome:Outcome; p_problem:Problem };
const prefix='itpc:attempt:';
const pending=new Map<string,Attempt>();
const inFlight=new Set<string>();
let active:Owner|undefined;
let timer:ReturnType<typeof setTimeout>|undefined;
let syncing=false;
const belongs=(a:Attempt)=>a.p_employee===active?.id && a.p_governorate===active.governorate;

function schedule(delay:number) {
  clearTimeout(timer);
  timer=setTimeout(()=>void flush(),delay);
}
function drop(id:string) {
  pending.delete(id);
  try { localStorage.removeItem(prefix+id); } catch { /* storage unavailable */ }
}
function save(a:Attempt) {
  pending.set(a.p_ref,a);
  try { localStorage.setItem(prefix+a.p_ref,JSON.stringify(a)); } catch { /* memory fallback */ }
  const mine=Array.from(pending.values()).filter(b=>b.p_employee===a.p_employee).sort((x,y)=>Date.parse(x.p_time)-Date.parse(y.p_time));
  if(mine.length>50) drop(mine[0].p_ref);
}
async function flush() {
  if(syncing || !active || !navigator.onLine) return;
  syncing=true;
  let delay=1200;
  try {
    for(const a of pending.values()) {
      if(!belongs(a) || inFlight.has(a.p_ref)) continue;
      if(Date.now()-Date.parse(a.p_time)>7*86400000) { drop(a.p_ref); continue; }
      // Only send the diagnostic envelope. Never re-submit the business request.
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),15000);
      const {data,error}=await Promise.resolve(supabase.rpc('report_request_attempt',a).abortSignal(controller.signal))
        .finally(()=>clearTimeout(timeout));
      if(data===true || error?.code?.startsWith('22')) drop(a.p_ref);
      else delay=60000;
      break;
    }
  } catch { delay=60000; }
  finally {
    syncing=false;
    if(active && Array.from(pending.values()).some(a=>belongs(a)&&!inFlight.has(a.p_ref))) schedule(delay);
  }
}

export function monitorSubmissions(id?:string,governorate?:string|null) {
  active=id && governorate ? {id,governorate} : undefined;
  if(!active) return;
  try {
    for(const key of Object.keys(localStorage).filter(k=>k.startsWith(prefix))) {
      try {
        const a:Attempt=JSON.parse(localStorage.getItem(key) || 'null');
        if(!a || prefix+a.p_ref!==key || !Number.isFinite(Date.parse(a.p_time)) ||
          Date.now()-Date.parse(a.p_time)>7*86400000) { localStorage.removeItem(key); continue; }
        if(belongs(a) && !pending.has(a.p_ref)) pending.set(a.p_ref,a);
      } catch { /* skip damaged local record */ }
    }
  } catch { /* private browsing */ }
  const resume=()=>schedule(1000+Math.random()*2500);
  window.addEventListener('online',resume);
  if(pending.size) resume();
  return ()=>{ active=undefined; clearTimeout(timer); window.removeEventListener('online',resume); };
}

function start(id:string|undefined,kind:string,target?:string|null):Attempt|undefined {
  if(!id || active?.id!==id || !active.governorate) return;
  try {
    return {p_employee:id,p_governorate:active.governorate,p_ref:crypto.randomUUID(),p_kind:kind,
      p_target:target && /^\d{4}-\d{2}-\d{2}$/.test(target)?target:null,
      p_time:new Date().toISOString(),p_outcome:'uncertain',p_problem:'incomplete'};
  } catch { return; }
}
// The browser can fire one invalid event per field on the same submit.
const invalidForms=new WeakSet<HTMLFormElement>();
export function invalidSubmission(form:HTMLFormElement,id:string|undefined,kind:string,target?:string|null) {
  if(invalidForms.has(form)) return;
  invalidForms.add(form);
  setTimeout(()=>invalidForms.delete(form),0);
  blockedSubmission(id,kind,target,'required');
}

export function blockedSubmission(id:string|undefined,kind:string,target:string|null|undefined,problem:Problem) {
  const a=start(id,kind,target);
  if(a) { save({...a,p_outcome:'blocked',p_problem:problem}); schedule(350); }
}

function classify(error:unknown,status:number):[Outcome,Problem] {
  const e=error as {code?:string;message?:string;name?:string};
  const msg=String(e?.message||'');
  if(status===401) return ['failed','session'];
  if(status===403 || e?.code==='42501') return ['failed','permission'];
  if(status===429) return ['failed','limit'];
  if(status===408 || status===504 || /timeout|aborted|timed out/i.test(msg)) return ['uncertain','timeout'];
  if(status===0) return ['uncertain',navigator.onLine?'network':'offline'];
  if(status>=500) return ['uncertain','server'];
  if(e?.code==='23505' || /مكرر|سبق|موجود مسبق/.test(msg)) return ['failed','duplicate'];
  if(/تداخل|تعارض/.test(msg)) return ['failed','conflict'];
  if(/رصيد/.test(msg)) return ['failed','balance'];
  if(/مسؤول|مشرف/.test(msg)) return ['failed','manager'];
  if(/المدة|مدة/.test(msg)) return ['failed','duration'];
  if(/وقت|ساعة|تاريخ/.test(msg)) return ['failed','timing'];
  return ['failed','rule'];
}

export async function submitTracked(id:string|undefined,kind:string,target:string|null|undefined,
  rpc:string,args:Record<string,unknown>) {
  const a=start(id,kind,target);
  const call=supabase.rpc(rpc,args);
  if(!a) return await call;
  inFlight.add(a.p_ref);
  save(a);
  try {
    const result=await call.setHeader('x-client-info','itpc-attempt/'+a.p_ref);
    const {data,error,status}=result;
    if(data?.status==='no_manager_available') { a.p_outcome='failed'; a.p_problem='manager'; }
    else if(error || data?.success===false) [a.p_outcome,a.p_problem]=classify(error||data,status);
    else if(data!=null) { a.p_outcome='acknowledged'; a.p_problem='reply'; }
    return result;
  } catch(error) {
    [a.p_outcome,a.p_problem]=classify(error,0);
    throw error;
  } finally {
    inFlight.delete(a.p_ref);
    save(a);
    schedule(350);
  }
}
