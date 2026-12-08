#!/bin/bash
D=/home/muslim/inftelekarbala/supabase/docker
docker ps --format '{{.Names}}\t{{.Ports}}' | grep -E '80|443|8000'
echo "=== kong.yml head ==="; sed -n 1,30p $D/volumes/api/kong.yml
echo "=== kong env ==="; grep -nE 'KONG_(SSL|NGINX|HEADERS|PROXY_LISTEN)' $D/docker-compose.yml
echo "=== nginx conf in containers/home ==="; ls /home/muslim/inftelekarbala/*.conf /home/muslim/inftelekarbala/nginx* 2>/dev/null; docker exec supabase-kong sh -c 'ls /home/kong 2>/dev/null; grep -rn "add_header\|ssl_protocols" /home/kong/*.conf /usr/local/kong/nginx-kong.conf 2>/dev/null | head -20'
for u in "/storage/v1/object/public/avatar-images/x" "/functions/v1/send-notification" "/auth/v1/settings" "/" "/realtime/v1/websocket"; do
 echo "--- $u"; curl -s -o /dev/null -D - -X OPTIONS -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: POST' "http://127.0.0.1:80$u" | grep -iE 'HTTP/|access-control-allow-(origin|cred)|x-content-type|^server|^via|strict'
 curl -s -o /dev/null -D - "http://127.0.0.1:80$u" | grep -iE 'HTTP/|x-content-type|^server'
done
echo "=== TLS 8443 ==="; for v in tls1 tls1_1 tls1_2 tls1_3; do echo -n "$v: "; timeout 5 openssl s_client -connect 127.0.0.1:8443 -$v </dev/null 2>&1 | grep -qE 'Cipher is [A-Z0-9]' && echo ACCEPT || echo reject; done
echo "=== recover rate ==="; for i in 1 2 3 4 5 6; do curl -s -o /dev/null -w '%{http_code} ' -X POST -H "apikey: $(grep ^ANON_KEY= $D/.env|cut -d= -f2-)" -H 'Content-Type: application/json' -d '{"email":"nouser-ratetest@example.invalid"}' http://127.0.0.1:80/auth/v1/recover; done; echo
