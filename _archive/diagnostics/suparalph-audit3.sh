#!/bin/bash
D=/home/muslim/inftelekarbala/supabase/docker
ANON=$(grep ^ANON_KEY= $D/.env|cut -d= -f2-)
echo "=== kong real ip ==="; grep -nE 'TRUSTED_IPS|REAL_IP' $D/docker-compose.yml; docker logs --since 10m supabase-kong 2>&1 | grep -v 127.0.0.1 | tail -3 | cut -c1-200
echo "=== functions GET evil origin ==="; curl -s -o /dev/null -D - -H 'Origin: https://evil.example' http://127.0.0.1/functions/v1/gis-overpass | grep -iE 'HTTP/|access-control'
echo "=== storage public object headers ==="; F=$(docker exec supabase-db psql -U postgres -tAc "select bucket_id||'/'||name from storage.objects o join storage.buckets b on b.id=o.bucket_id where b.public limit 1"); echo "obj=$F"; [ -n "$F" ] && curl -s -o /dev/null -D - -H 'Origin: https://evil.example' "http://127.0.0.1/storage/v1/object/public/$F" | grep -iE 'HTTP/|access-control|content-type|x-content'
echo "=== buckets ==="; docker exec supabase-db psql -U postgres -tAc "select id,public,file_size_limit,allowed_mime_types from storage.buckets"
b64(){ openssl base64 -A | tr '+/' '-_' | tr -d '='; }
H=$(printf '{"alg":"none","typ":"JWT"}'|b64); P=$(printf '{"role":"service_role","iss":"supabase","exp":9999999999}'|b64)
echo -n "alg=none service_role -> "; curl -s -o /dev/null -w '%{http_code}\n' -H "apikey: $ANON" -H "Authorization: Bearer $H.$P." "http://127.0.0.1/rest/v1/profiles?select=id&limit=1"
H2=$(printf '{"alg":"HS256","typ":"JWT"}'|b64); S=$(printf '%s' "$H2.$P" | openssl dgst -sha256 -hmac 'wrongsecret' -binary | b64)
echo -n "HS256 wrong key service_role -> "; curl -s -o /dev/null -w '%{http_code}\n' -H "apikey: $ANON" -H "Authorization: Bearer $H2.$P.$S" "http://127.0.0.1/rest/v1/profiles?select=id&limit=1"
echo -n "anon key only profiles -> "; curl -s -w ' %{http_code}\n' -H "apikey: $ANON" -H "Authorization: Bearer $ANON" "http://127.0.0.1/rest/v1/profiles?select=id&limit=1" | cut -c1-120
echo -n "anon payload: "; echo $ANON | cut -d. -f2 | tr '_-' '/+' | base64 -d 2>/dev/null; echo
echo -n "service key == anon? "; [ "$ANON" = "$(grep ^SERVICE_ROLE_KEY= $D/.env|cut -d= -f2-)" ] && echo YES || echo no
