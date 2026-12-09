#!/bin/bash
# C1: تعطيل بروتوكول S3 وتوليد مفتاحي S3 عشوائيين قويين
set -e
D=/home/muslim/inftelekarbala/supabase/docker
ENV=$D/.env
DC=$D/docker-compose.yml

[ -f "$ENV.bak-20261210-s3" ] || cp "$ENV" "$ENV.bak-20261210-s3"
[ -f "$DC.bak-20261210-s3" ] || cp "$DC" "$DC.bak-20261210-s3"

NEW_ID=$(openssl rand -hex 24)
NEW_SEC=$(openssl rand -hex 32)

python3 - "$ENV" "$DC" "$NEW_ID" "$NEW_SEC" <<'PY'
import sys, re
env_p, dc_p, nid, nsec = sys.argv[1:]

env = open(env_p, encoding='utf8').read()
env = re.sub(r'^S3_PROTOCOL_ACCESS_KEY_ID=.*$', f'S3_PROTOCOL_ACCESS_KEY_ID={nid}', env, flags=re.M)
env = re.sub(r'^S3_PROTOCOL_ACCESS_KEY_SECRET=.*$', f'S3_PROTOCOL_ACCESS_KEY_SECRET={nsec}', env, flags=re.M)
if re.search(r'^S3_PROTOCOL_ENABLED=', env, flags=re.M):
    env = re.sub(r'^S3_PROTOCOL_ENABLED=.*$', 'S3_PROTOCOL_ENABLED=false', env, flags=re.M)
else:
    env += '\nS3_PROTOCOL_ENABLED=false\n'
open(env_p, 'w', encoding='utf8').write(env)

dc = open(dc_p, encoding='utf8').read()
if 'S3_PROTOCOL_ENABLED:' not in dc:
    anchor = '      S3_PROTOCOL_ACCESS_KEY_SECRET: ${S3_PROTOCOL_ACCESS_KEY_SECRET}'
    assert anchor in dc, 'S3 anchor not found in docker-compose.yml'
    dc = dc.replace(anchor, anchor + '\n      S3_PROTOCOL_ENABLED: ${S3_PROTOCOL_ENABLED:-false}', 1)
    open(dc_p, 'w', encoding='utf8').write(dc)
PY

cd $D && /usr/local/bin/docker-compose up -d --no-deps storage >/dev/null 2>&1
sleep 4
docker ps --filter name=supabase-storage --format '{{.Names}}\t{{.Status}}'
grep -E '^S3_PROTOCOL_ENABLED=' $ENV
grep -q '625729a08b95bf1b7ff351a663f3a23c' $ENV && echo "OLD_KEY_STILL_THERE!" || echo "OLD_S3_KEYS_ROTATED_OK"
curl -s -o /dev/null -w "S3_ENDPOINT_HTTP=%{http_code}\n" http://127.0.0.1/storage/v1/s3
