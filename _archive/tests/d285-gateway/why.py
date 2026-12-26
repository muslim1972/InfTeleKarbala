import sys,json,collections as c
n=c.Counter();ex={}
for l in sys.stdin:
    if l[0]!='{': continue
    d=json.loads(l);n[d['why'] or 'مرّ']+=1
    if d['why']: ex.setdefault(d['why'],set()).add(d['m']+' '+d['p'][:60])
print(dict(n))
for k,v in ex.items(): print(k,len(v),sorted(v))
