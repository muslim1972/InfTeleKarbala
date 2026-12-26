# يبني بيئة الاختبار: كل سر في .env الحي يُستبدل بقيمة مولدة، ثم يُتحقق أن أياً من الأسرار الحية لم يبق. لا يطبع قيمة
import subprocess,re,secrets,hmac,hashlib,base64,json,time,sys
live={}
for l in open('/home/muslim/inftelekarbala/supabase/docker/.env',errors='replace'):
    m=re.match(r'([A-Z][A-Z0-9_]*)=(.*)',l.strip())
    if m: live[m[1]]=m[2].strip().strip('"\'')
b=lambda x:base64.urlsafe_b64encode(x).rstrip(b'=').decode()
JS=secrets.token_hex(32); PW=secrets.token_hex(16)
def jwt(role):
    h=b(b'{"alg":"HS256","typ":"JWT"}')+'.'+b(json.dumps({'role':role,'iss':'d285','exp':int(time.time())+86400}).encode())
    return h+'.'+b(hmac.new(JS.encode(),h.encode(),hashlib.sha256).digest())
AK,SK=jwt('anon'),jwt('service_role')
fixed={'JWT_SECRET':JS,'POSTGRES_PASSWORD':PW,'ANON_KEY':AK,'SERVICE_ROLE_KEY':SK}
services=['supabase-db','supabase-auth','supabase-rest','supabase-imgproxy','supabase-storage','realtime-dev.supabase-realtime','supabase-edge-functions','supabase-kong']
envs={c:[e for e in json.loads(subprocess.check_output(['docker','inspect',c,'--format','{{json .Config.Env}}']))] for c in services}
SECRET=re.compile(r'^(?!.*(?:_LOG|_LIMIT|_URL)$).*(KEY|SECRET|PASS|TOKEN|PW|COOKIE|JWKS|SALT|ACCESS)')
sub={}
for k,v in live.items():
    if len(v)>=8 and SECRET.search(k) and not v.isdigit(): sub.setdefault(v,fixed.get(k))
for c in envs:
    for e in envs[c]:
        k,_,v=e.partition('=')
        if len(v)>=8 and SECRET.search(k) and not v.isdigit() and not v.startswith('http') and v not in('true','false'): sub.setdefault(v,None)
def fake(old):
    if old.startswith('[') or old.startswith('{'): return ''
    if old.count('.')==2 and old.startswith('eyJ'):
        try: role=json.loads(base64.urlsafe_b64decode(old.split('.')[1]+'==')).get('role')
        except Exception: role=None
        return {'anon':AK,'service_role':SK}.get(role,AK)
    return secrets.token_hex(max(8,len(old)//2))[:max(16,len(old))] if len(old)!=16 else secrets.token_hex(8)
sub={k:(v or fake(k)) for k,v in sub.items()}
order=sorted(sub,key=len,reverse=True); left=0
for c in services:
    out=[]
    for e in envs[c]:
        if not e or '\n' in e: continue
        for o in order: e=e.replace(o,sub[o])
        left+=sum(o in e for o in order if sub[o] not in o)
        out.append(e)
    open('env.'+c,'w').write('\n'.join(out)+'\n')
if left: sys.exit('بقي سر حي في بيئة الاختبار')
TP=secrets.token_urlsafe(18)
open('env.test','w').write(f'JS={JS}\nAK={AK}\nSK={SK}\nTP={TP}\nPG=postgres://supabase_admin:{PW}@db:5432/postgres\n')
roles=['postgres','authenticator','supabase_auth_admin','supabase_storage_admin','supabase_admin','supabase_functions_admin','supabase_replication_admin','supabase_read_only_user','dashboard_user','pgbouncer']
open('passwords.sql','w').write(''.join(f"do $$ begin if exists(select 1 from pg_roles where rolname='{r}') then alter role {r} password '{PW}'; end if; end $$;\n" for r in roles)+f"create schema if not exists d285; create table d285.tp as select '{TP}'::text p;\n")
print('أسرار مستبدلة:',len(sub),'| بقي حي:',left)
