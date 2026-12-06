#!/usr/bin/env bash
# =====================================================================
# D169 (Stage 2): ضبط PostgreSQL 17 + Supavisor + PostgREST + GoTrue + Kong
# لذروة 2,000 مستخدم متزامن على الخادم (4 vCPU / 7.8 GB RAM)
# =====================================================================
set -euo pipefail

SB_DIR="/home/muslim/inftelekarbala/supabase/docker"
cd "$SB_DIR"

echo "=== 1) نسخ احتياطي لـ .env ورفع حدود Supavisor Pooler ==="
cp -n .env .env.bak.d169 || true
sed -i 's/^POOLER_DEFAULT_POOL_SIZE=.*/POOLER_DEFAULT_POOL_SIZE=60/' .env
sed -i 's/^POOLER_MAX_CLIENT_CONN=.*/POOLER_MAX_CLIENT_CONN=1000/' .env
sed -i 's/^POOLER_DB_POOL_SIZE=.*/POOLER_DB_POOL_SIZE=20/' .env
grep -E "^POOLER_" .env

echo "=== 2) كتابة docker-compose.override.yml لرفع سعة Kong و PostgREST و GoTrue ==="
cat <<'EOF' > "$SB_DIR/docker-compose.override.yml"
services:
  kong:
    ulimits:
      nofile:
        soft: 65535
        hard: 65535
    environment:
      KONG_NGINX_WORKER_PROCESSES: "auto"
      KONG_NGINX_MAIN_WORKER_RLIMIT_NOFILE: "65535"
      KONG_NGINX_EVENTS_WORKER_CONNECTIONS: "8192"
      KONG_NGINX_EVENTS_MULTI_ACCEPT: "on"
      KONG_UPSTREAM_KEEPALIVE_POOL_SIZE: "128"
      KONG_UPSTREAM_KEEPALIVE_MAX_REQUESTS: "1000"
      KONG_NGINX_HTTP_KEEPALIVE_REQUESTS: "1000"
      KONG_NGINX_HTTP_KEEPALIVE_TIMEOUT: "65s"

  rest:
    environment:
      PGRST_DB_POOL: "60"
      PGRST_DB_POOL_ACQUISITION_TIMEOUT: "15"

  auth:
    environment:
      GOTRUE_DB_MAX_POOL_SIZE: "40"

  db:
    shm_size: 3gb
EOF

echo "=== 3) ضبط PostgreSQL 17 عبر ALTER SYSTEM (آمن ورسمي) ==="
docker exec -i supabase-db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 <<'SQL'
ALTER SYSTEM SET max_connections = '300';
ALTER SYSTEM SET shared_buffers = '2GB';
ALTER SYSTEM SET effective_cache_size = '5GB';
ALTER SYSTEM SET work_mem = '8MB';
ALTER SYSTEM SET maintenance_work_mem = '256MB';
ALTER SYSTEM SET checkpoint_completion_target = '0.9';
ALTER SYSTEM SET random_page_cost = '1.1';
ALTER SYSTEM SET effective_io_concurrency = '200';
SQL

echo "=== 4) تطبيق docker-compose.override.yml صراحةً وإعادة إنشاء الحاويات المضبوطة ==="
DC=$(command -v docker-compose || echo "docker compose")
echo "Using compose binary: $DC"
$DC -f docker-compose.yml -f docker-compose.override.yml up -d --no-deps --force-recreate db
echo "Waiting for supabase-db to be healthy..."
for i in $(seq 1 30); do
  STATUS=$(docker inspect --format='{{.State.Health.Status}}' supabase-db 2>/dev/null || echo "starting")
  if [ "$STATUS" = "healthy" ]; then
    echo "supabase-db is healthy!"
    break
  fi
  sleep 2
done

$DC -f docker-compose.yml -f docker-compose.override.yml up -d --no-deps --force-recreate supavisor rest auth kong
sleep 6

echo "=== 4.5) ضبط healthcheck لحاوية inftele-frontend-nginx ==="
MUID=$(id -u muslim)
MGID=$(id -g muslim)
docker rm -f inftele-frontend-nginx 2>/dev/null || true
docker run -d \
  --name inftele-frontend-nginx \
  --restart unless-stopped \
  --network host \
  --user "${MUID}:${MGID}" \
  --ulimit nofile=65535:65535 \
  --health-cmd="curl -sf http://127.0.0.1:3001/ >/dev/null || exit 1" \
  --health-interval=15s \
  --health-timeout=5s \
  --health-retries=3 \
  -v "/home/muslim/inftelekarbala/nginx-frontend:/etc/inftele-nginx:ro" \
  -v "/home/muslim/inftelekarbala/dist:/srv/main:ro" \
  -v "/home/muslim/intkarbala/dist:/srv/band:ro" \
  --entrypoint /usr/local/openresty/nginx/sbin/nginx \
  kong/kong:3.9.1 \
  -g "daemon off;" -c /etc/inftele-nginx/nginx.conf
sleep 2

echo "=== 5) التحقق النهائي من إعدادات PostgreSQL و Kong و PostgREST و GoTrue ==="
docker exec supabase-db psql -U postgres -d postgres -c "
SHOW max_connections;
SHOW shared_buffers;
SHOW effective_cache_size;
SHOW work_mem;
"
docker ps --format "table {{.Names}}\t{{.Status}}"
echo "=== VERIFY KONG NOFILE & WORKERS ==="
docker exec supabase-kong grep -i "open files" /proc/1/limits || true
docker inspect supabase-rest --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E 'PGRST_DB_POOL' || true
docker inspect supabase-auth --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E 'GOTRUE_DB_MAX_POOL_SIZE' || true
echo "=== STAGE 2 DONE ==="
