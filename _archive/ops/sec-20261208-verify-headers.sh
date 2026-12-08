#!/bin/bash
ANON=$(grep ^ANON_KEY= /home/muslim/inftelekarbala/supabase/docker/.env | cut -d= -f2-)
for u in /storage/v1/object/public/x /auth/v1/settings /rest/v1/ /; do
  echo "--- $u"
  curl -s -D - -o /dev/null -H "apikey: $ANON" "http://127.0.0.1$u" | grep -iE 'HTTP/|x-content-type-options|permissions-policy|x-storage' || true
done
echo "=== RESTART FRONTEND NGINX ==="
docker restart inftele-frontend-nginx >/dev/null 2>&1
sleep 3
echo "--- local /"
curl -s -D - -o /dev/null http://127.0.0.1/ | grep -iE 'HTTP/|permissions-policy|x-content-type-options' || true
