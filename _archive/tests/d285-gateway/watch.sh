#!/bin/bash
# قراءة فقط: حركة البوابة الحية وما رُفض ولماذا. watch.sh [دقائق]
M=${1:-15}
docker logs --since ${M}m inftele-gateway 2>/dev/null | python3 -c "
import sys,json,collections as c
n=0;st=c.Counter();why=c.Counter();ex=c.defaultdict(c.Counter);bad=c.Counter();ip=set();rt=[];lim=c.Counter();svc=c.Counter()
for l in sys.stdin:
    if l[0]!='{': print('!',l[:160]);continue
    d=json.loads(l);n+=1;st[d['s']]+=1;ip.add(d['ip']);lim[d['lim']]+=1;p=d['p'].split('/')
    if len(p)>2 and p[2]=='v1': svc[p[1]]+=1
    if d['why']: why[d['why']]+=1;ex[d['why']][d['m']+' '+d['p'][:60]]+=1
    elif d['s']>=400: bad[str(d['s'])+' '+d['m']+' '+d['p'][:60]]+=1
    if d['s']!=101: rt.append(d['rt'])
rt.sort();print('طلبات',n,'عناوين',len(ip),'حالات',dict(st));print('خدمات',dict(svc),'حدود',dict(lim),'P95',rt[int(len(rt)*.95)] if rt else '-')
print('رُفض',dict(why))
for w,k in ex.items(): print('  ',w,k.most_common(8))
print('أخطاء خلفية',bad.most_common(12))"
docker ps --format '{{.Names}} {{.Status}}' | grep -E '^(inftele-gateway|supabase-kong) '
echo "begin read only; select minute,requests,failures from monitor_private.traffic order by minute desc limit 4; commit;" | docker exec -i supabase-db psql -X -U postgres -d postgres -qAt
echo "أحدث عناوين الجلسات (خاص/عام):"; echo "begin read only; select count(*), count(*) filter(where ip <<= '172.16.0.0/12') from auth.sessions where created_at > now()-interval '${M} minutes'; commit;" | docker exec -i supabase-db psql -X -U postgres -d postgres -qAt
