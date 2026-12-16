"""D224: run under the existing VPS operator's cron with flock.
No raw access log, URL, client or header data is written to disk or SQL.
"""
import collections
import datetime
import json
import re
import subprocess
import threading
import time

PSQL = ['docker','exec','-i','supabase-db','psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-qAt']
ACCESS = re.compile(rb'^([0-9T:-]{19})\.\d+Z \S+ - \S+ \[[^\]]+\] "[A-Z]+ [^"]+ HTTP/[0-9.]+" ([1-5]\d\d) ')
lock = threading.Lock()
seconds = collections.defaultdict(collections.Counter)
errors = collections.defaultdict(collections.Counter)
dirty = set()

def collect():
    start = (int(time.time())//60 - 1500)*60
    seeded = False
    with subprocess.Popen(['docker','logs','--follow','--timestamps','--since',str(start),'supabase-kong'],
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as stream:
        def consume():
            for line in stream.stdout:
                match = ACCESS.match(line)
                if not match:
                    continue
                stamp, status = match.groups()
                second = int(datetime.datetime.fromisoformat(stamp.decode()+'+00:00').timestamp())
                minute = second - second%60
                with lock:
                    seconds[minute][second] += 1
                    if status >= b'400':
                        errors[minute][int(status)] += 1
                    dirty.add(minute)

        reader = threading.Thread(target=consume,daemon=True)
        reader.start()
        try:
            while reader.is_alive():
                time.sleep(10)
                if not reader.is_alive():
                    break
                now = int(time.time())
                minute = now - now%60
                rows = []
                with lock:
                    if not seconds or (not seeded and max(seconds)<minute-60):
                        continue
                    if not seeded:
                        dirty.update(range(min(seconds)+60,minute+1,60))
                        seeded = True
                    dirty.update((minute-60,minute))
                    for m in sorted(dirty):
                        counts = seconds[m]
                        rows.append("(%d,%d,%d,'%s')" % (m,sum(counts.values()),max(counts.values(),default=0),json.dumps(errors[m])))
                    dirty.clear()
                    for m in list(seconds):
                        if m < minute-120:
                            del seconds[m], errors[m]
                sql = """insert into monitor_private.traffic
                  select to_timestamp(m),n,p,e::jsonb,now() from (values """ + ','.join(rows) + """) as v(m,n,p,e)
                  on conflict(minute) do update set requests=excluded.requests,peak=excluded.peak,
                  failures=excluded.failures,sampled=now()
                  where excluded.requests>=monitor_private.traffic.requests;"""
                subprocess.run(PSQL,input=sql.encode(),check=True,timeout=8)
        finally:
            if stream.poll() is None:
                stream.terminate()

if __name__ == '__main__':
    collect()
