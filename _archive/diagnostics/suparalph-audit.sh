#!/bin/bash
# تدقيق قراءة فقط لنتائج SupaRalph — لا يعدّل شيئاً
D=/home/muslim/inftelekarbala/supabase/docker
echo "=== LISTENERS ==="; ss -ltnp 2>/dev/null | grep -E ':(80|443|8000|8443|3000|5173|8080) ' 
echo "=== WEB PROCS ==="; ps -eo pid,user,cmd | grep -Ei 'http.server|nginx|caddy|serve' | grep -v grep | head
echo "=== NGINX ==="; ls /etc/nginx/sites-enabled 2>/dev/null; grep -rhE 'ssl_protocols|add_header|listen|server_name|proxy_pass' /etc/nginx/sites-enabled /etc/nginx/nginx.conf 2>/dev/null | sort -u | head -40
echo "=== ENV (secrets masked) ==="
grep -E '^(JWT_EXPIRY|DISABLE_SIGNUP|ENABLE_|SITE_URL|ADDITIONAL_REDIRECT_URLS|API_EXTERNAL_URL|SUPABASE_PUBLIC_URL|GOTRUE_|SMTP_HOST|SMTP_PORT|MAILER_)' $D/.env
echo "JWT_SECRET_LEN=$(grep -E '^JWT_SECRET=' $D/.env | cut -d= -f2- | tr -d '\r\n' | wc -c)"
grep -qE '^JWT_SECRET=your-super-secret-jwt-token-with-at-least-32-characters-long' $D/.env && echo "JWT_SECRET=DEFAULT!!!" || echo "JWT_SECRET=not-default"
echo "=== AUTH compose env (rate/otp/mfa) ==="; grep -nE 'GOTRUE_(RATE|SECURITY|MFA|PASSWORD|SMS_OTP|MAILER_OTP|JWT_EXP|EXTERNAL_PHONE|SMS_AUTOCONFIRM)' $D/docker-compose.yml
echo "=== KONG cors/headers ==="; grep -nE 'cors|origins|nosniff|response-transformer|rate-limiting|X-Content' $D/volumes/api/kong.yml | head -40
echo "=== LIVE HEADERS ==="
for u in "http://127.0.0.1:8000/storage/v1/object/public/x" "http://127.0.0.1:8000/functions/v1/send-notification" "http://127.0.0.1:8000/auth/v1/settings"; do
 echo "--- $u"; curl -s -o /dev/null -D - -X OPTIONS -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: POST' "$u" | grep -iE 'HTTP/|access-control-allow-origin|x-content-type|server|via'
done
echo "=== FUNCTIONS CORS ==="; grep -rn "Access-Control-Allow-Origin" $D/volumes/functions 2>/dev/null | head
echo "=== AUTH LOG rate ==="; docker logs --since 72h supabase-auth 2>&1 | grep -ciE 'otp|recover'
