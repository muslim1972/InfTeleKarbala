#!/bin/bash
# D280: قراءة فقط. حالة اشتراكات آخر المستلمين لدى OneSignal، أعداد مجمّعة بلا معرّفات. المفتاح لا يظهر في الناتج ولا في قائمة العمليات
set -euo pipefail
K=$(docker exec supabase-edge-functions printenv ONESIGNAL_REST_API_KEY); K=${K#Basic }
A=$(docker exec supabase-edge-functions printenv VITE_ONESIGNAL_APP_ID || true); A=${A:-beae0757-7abe-46a8-b223-8f6c65e47fb5}
case "$K" in os_v2_app_*) H="Key $K";; *) H="Basic $K";; esac
export H A
docker exec -i supabase-db psql -X -A -t -U supabase_admin -d postgres -c "set default_transaction_read_only=on" -c "select recipient_id from public.push_log where sent_at is not null group by 1 order by max(sent_at) desc limit 60" | grep -E '^[0-9a-f-]{36}$' |
xargs -P 6 -I{} sh -c 'printf "header = \"Authorization: %s\"\n" "$H" | curl -s -m 10 -K - -w "\n%{http_code}\n" "https://api.onesignal.com/apps/$A/users/by/external_id/{}" | tr "\n" " "; echo' |
python3 -I -c '
import sys,json,re,collections,time
C=collections.Counter;http=C();per=C();st=C();sdk=C();age=C();n=0
for l in sys.stdin:
    m=re.match(r"(.*)\s(\d{3})\s*$",l.strip())
    if not m: http["bad"]+=1; continue
    http[m[2]]+=1
    try: d=json.loads(m[1])
    except Exception: continue
    if m[2]!="200": per["no user"]+=1; continue
    n+=1; S=[s for s in d.get("subscriptions",[]) if "Push" in s.get("type","")]
    on=[s for s in S if s.get("enabled") and s.get("notification_types",0)>0]
    per["%s"%("no push subscription" if not S else "has enabled" if on else "all disabled")]+=1
    la=d.get("properties",{}).get("last_active") or 0
    age[("enabled" if on else "not enabled")+" / last active "+("<7d" if time.time()-la<604800 else "<30d" if time.time()-la<2592000 else ">30d")]+=1
    for s in S:
        st["%s enabled=%s types=%s token=%s"%(s.get("type"),s.get("enabled"),s.get("notification_types"),bool(s.get("token")))]+=1
        sdk["%s | %s | sdk %s"%(s.get("type"),str(s.get("device_os"))[:12],s.get("sdk"))]+=1
for t,c in (("http",http),("users",per),("activity",age),("subscriptions",st),("devices",sdk)):
    print("==",t); [print("  ",v,k) for k,v in c.most_common(25)]
'
