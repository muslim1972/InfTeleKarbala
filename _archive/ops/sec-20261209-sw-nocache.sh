#!/bin/bash
set -e
NC=/home/muslim/inftelekarbala/nginx-frontend/nginx.conf
[ -f "$NC.bak-20261209-sw" ] || cp "$NC" "$NC.bak-20261209-sw"
python3 - "$NC" <<'PY'
import sys
p=sys.argv[1]; s=open(p,encoding='utf8').read()
if 'location = /sw.js' in s:
    print('already present'); sys.exit(0)
target = '        # 2. نماذج الذكاء الاصطناعي'
add = """        location = /sw.js {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
        }

        location = /registerSW.js {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
        }

"""
assert target in s, 'target not found'
s = s.replace(target, add + target, 1)
open(p, 'w', encoding='utf8').write(s)
print('nginx.conf updated')
PY
docker restart inftele-frontend-nginx >/dev/null
sleep 3
curl -s -D - -o /dev/null http://127.0.0.1/sw.js | grep -iE 'HTTP/|cache-control|x-content-type'
