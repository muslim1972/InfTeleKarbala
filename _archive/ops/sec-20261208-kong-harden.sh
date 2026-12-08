#!/bin/bash
# OPS: تحصين kong.yml + تفعيل response-transformer في docker-compose.yml
set -e
D=/home/muslim/inftelekarbala/supabase/docker
K=$D/volumes/api/kong.yml
DC=$D/docker-compose.yml

[ -f $K.bak-20261208-sec ] || cp $K $K.bak-20261208-sec
[ -f $DC.bak-20261208-sec ] || cp $DC $DC.bak-20261208-sec

python3 - "$K" "$DC" <<'PY'
import sys

k_path, dc_path = sys.argv[1], sys.argv[2]

# 1) تفعيل response-transformer في KONG_PLUGINS داخل docker-compose.yml
dc = open(dc_path, encoding='utf8').read()
if 'response-transformer' not in dc:
    old_p = 'KONG_PLUGINS: request-transformer,cors,key-auth,acl,basic-auth,request-termination,ip-restriction,post-function'
    new_p = 'KONG_PLUGINS: request-transformer,response-transformer,cors,key-auth,acl,basic-auth,request-termination,ip-restriction,post-function'
    assert old_p in dc, "KONG_PLUGINS line not found in docker-compose.yml"
    dc = dc.replace(old_p, new_p, 1)
    open(dc_path, 'w', encoding='utf8').write(dc)
    print('docker-compose.yml updated')

# 2) تعديل kong.yml
s = open(k_path, encoding='utf8').read()
if 'auth-v1-blocked-unused' not in s:
    s = s.replace(
        "plugins:\n  - name: cors\n",
        "plugins:\n  - name: response-transformer\n    config:\n      add:\n        headers:\n          - \"X-Content-Type-Options: nosniff\"\n      remove:\n        headers:\n          - \"X-Storage-Version\"\n  - name: cors\n",
        1
    )
    old_v = """        paths:
          - /auth/v1/verify
    plugins:
      #- name: cors
"""
    new_v = """        paths:
          - /auth/v1/verify
    plugins:
      - name: request-termination
        config:
          status_code: 404
          message: "Not Found"
"""
    assert old_v in s, "/auth/v1/verify block not found"
    s = s.replace(old_v, new_v, 1)

    blk = """services:
  ## SEC-2026-12-08: مسارات مصادقة غير مستخدمة في التطبيق — محجوبة (OTP brute force / reset abuse)
  - name: auth-v1-blocked-unused
    url: http://auth:9999/
    routes:
      - name: auth-v1-blocked-unused
        strip_path: true
        paths:
          - /auth/v1/otp
          - /auth/v1/magiclink
          - /auth/v1/recover
          - /auth/v1/signup
          - /auth/v1/resend
          - /auth/v1/sso
    plugins:
      - name: request-termination
        config:
          status_code: 404
          message: "Not Found"
"""
    assert s.count("\nservices:\n") == 1
    s = s.replace("\nservices:\n", "\n" + blk, 1)
    open(k_path, 'w', encoding='utf8').write(s)
    print('kong.yml patched')
else:
    print('kong.yml already patched')
PY

cd $D && /usr/local/bin/docker-compose up -d --no-deps kong >/dev/null 2>&1
for i in $(seq 1 30); do
  curl -s -o /dev/null http://127.0.0.1/auth/v1/health && break
  sleep 1
done

ANON=$(grep ^ANON_KEY= .env | cut -d= -f2-)
echo "=== BLOCKED AUTH ROUTES (expect 404) ==="
for u in otp magiclink recover signup verify resend; do
  echo -n "$u: "
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "apikey: $ANON" -H 'Content-Type: application/json' -d '{"email":"x@example.invalid"}' "http://127.0.0.1/auth/v1/$u"
done

echo "=== ACTIVE AUTH ROUTES ==="
echo -n "token(bad pw, expect 400): "
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "apikey: $ANON" -H 'Content-Type: application/json' -d '{"email":"x@example.invalid","password":"x"}' "http://127.0.0.1/auth/v1/token?grant_type=password"
echo -n "settings(expect 200): "
curl -s -o /dev/null -w '%{http_code}\n' -H "apikey: $ANON" "http://127.0.0.1/auth/v1/settings"

echo "=== NOSNIFF CHECK (expect 1 each) ==="
for u in /storage/v1/object/public/x /auth/v1/settings /rest/v1/ /; do
  c=$(curl -s -D - -o /dev/null -H "apikey: $ANON" "http://127.0.0.1$u" | grep -ci 'x-content-type-options: nosniff')
  echo "$u -> $c"
done

echo "=== NGINX-FRONTEND PERMISSIONS-POLICY ==="
docker restart inftele-frontend-nginx >/dev/null 2>&1
sleep 3
curl -s -D - -o /dev/null http://127.0.0.1/ | grep -iE 'permissions-policy|x-content-type'
