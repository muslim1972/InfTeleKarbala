#!/usr/bin/env bash
set -u

echo "=== 1. KONG TOTAL REQUESTS & PEAK REQ/SEC (11:25 - 11:36 UTC = 14:25 - 14:36 Baghdad) ==="
docker logs supabase-kong --since '2026-12-07T11:25:00Z' --until '2026-12-07T11:36:00Z' 2>&1 > /tmp/kong_peak.log
wc -l /tmp/kong_peak.log

echo "--- Requests per minute (11:25..11:35 UTC) ---"
grep -oE '07/Dec/2026:11:[0-9]{2}' /tmp/kong_peak.log | sort | uniq -c

echo "--- Top 15 busiest seconds (req/sec) ---"
grep -oE '07/Dec/2026:11:[0-9]{2}:[0-9]{2}' /tmp/kong_peak.log | sort | uniq -c | sort -rn | head -n 15

echo "--- HTTP Status code distribution ---"
awk '{for(i=1;i<=NF;i++) if($i ~ /^HTTP\/[0-9.]+/) {print $(i+1); break}}' /tmp/kong_peak.log | sort | uniq -c | sort -rn | head -n 20

echo "--- Top 20 Endpoints during peak ---"
awk '{for(i=1;i<=NF;i++) if($i ~ /^"(GET|POST|PUT|PATCH|DELETE|OPTIONS)/) {gsub(/\?.*/,"",$(i+1)); print $i, $(i+1); break}}' /tmp/kong_peak.log | sort | uniq -c | sort -rn | head -n 20

echo "--- Source IPs hitting Kong (top 10) ---"
awk '{print $1}' /tmp/kong_peak.log | sort | uniq -c | sort -rn | head -n 10

echo "--- Kong errors/warnings/5xx/499/429 ---"
grep -iE '\[error\]|\[warn\]|\[crit\]|reset by peer|closed prematurely|timeout|refused|" (429|499|500|502|503|504) ' /tmp/kong_peak.log | head -n 30

echo "=== 2. FRONTEND NGINX CONFIG ==="
docker exec inftele-frontend-nginx cat /etc/nginx/nginx.conf 2>/dev/null
echo "--- default.conf ---"
docker exec inftele-frontend-nginx cat /etc/nginx/conf.d/default.conf 2>/dev/null

echo "=== 3. KONG.YML ROUTES ==="
docker exec supabase-kong cat /usr/local/kong/kong.yml 2>/dev/null | grep -E "name:|url:|paths:|plugins:|limit|timeout" | head -n 60

echo "=== 4. REALTIME / STORAGE / DB ERRORS AT PEAK ==="
echo "--- Realtime ---"
docker logs realtime-dev.supabase-realtime --since '2026-12-07T11:25:00Z' --until '2026-12-07T11:36:00Z' 2>&1 | grep -iE 'error|crash|exit|timeout|overload|limit' | head -n 15
echo "--- Storage ---"
docker logs supabase-storage --since '2026-12-07T11:25:00Z' --until '2026-12-07T11:36:00Z' 2>&1 | grep -iE 'error|timeout|500|502|503' | head -n 15
echo "--- PostgREST ---"
docker logs supabase-rest --since '2026-12-07T11:25:00Z' --until '2026-12-07T11:36:00Z' 2>&1 | grep -iE 'error|timeout|pool|503|500' | head -n 15
echo "--- Auth (429/5xx/error count) ---"
docker logs supabase-auth --since '2026-12-07T11:25:00Z' --until '2026-12-07T11:36:00Z' 2>&1 | grep -cE '"status":(429|500|502|503|504)'

rm -f /tmp/kong_peak.log
