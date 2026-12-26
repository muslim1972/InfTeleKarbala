# مسارات الإنتاج التي نجحت فعلاً (بلا معاملات سوى grant_type) + محاكاة الحدود على توقيتاتها. ملف مؤقت 0600 داخل الخادم يُحذف مع الحزمة
import re,subprocess,datetime,collections as c
r=re.compile(rb'^(\S+)Z (\S+) - \S+ \[[^\]]+\] "(\S+) (\S+)[^"]*" (\d+) ')
seen=c.Counter();api=c.defaultdict(list);pages=c.defaultdict(list);n=0;first=None
p=subprocess.Popen(['docker','logs','--timestamps','supabase-kong'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
for l in p.stdout:
    m=r.match(l)
    if not m: continue
    t,ip,me,u,s=m.groups(); n+=1; t=t.decode()[:26]; first=first or t; ts=datetime.datetime.fromisoformat(t).timestamp()
    path=u.split(b'?')[0]; g=re.search(rb'grant_type=[a-z_]+',u)
    (api if re.match(rb'/(rest|auth|storage|functions|realtime)/v1',path) else pages)[ip].append(ts)
    if int(s)<400: seen[(me+b' '+path+(b'?'+g[0] if g else b'')).decode('ascii','replace')]+=1
open('replay.txt','w').write('\n'.join(k for k in seen if len(k.split(' '))==2)+'\n')
print('طلبات السجل',n,'منذ',first,'| ناجحة',sum(seen.values()),'| مسارات مميزة',len(seen))
for name,d,rate,burst in(('api',api,30,300),('pages',pages,100,600)):
    worst=0;rej=0
    for ip,a in d.items():
        a.sort();x=0;last=a[0]
        for t in a:
            x=max(0,x-(t-last)*rate)+1; last=t
            if x>burst+1: rej+=1;x-=1
            worst=max(worst,x)
    print('حد',name,f'{rate}/ث burst {burst}: كان سيرفض',rej,'| أعلى تراكم لعنوان واحد',round(worst))
