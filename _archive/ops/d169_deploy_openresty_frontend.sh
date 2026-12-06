#!/usr/bin/env bash
# =====================================================================
# D169: ترقية خادم الواجهة من Python spa_server.py (backlog=5)
# إلى OpenResty Nginx 1.25.3.2 (Brotli + Gzip + backlog=8192 + nofile=65535)
# بدون الحاجة للإنترنت (باستخدام صورة kong/kong:3.9.1 الموجودة محلياً)
# =====================================================================
set -euo pipefail

CONF_DIR="/home/muslim/inftelekarbala/nginx-frontend"
mkdir -p "$CONF_DIR"

cat <<'EOF' > "$CONF_DIR/security-headers.conf"
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "SAMEORIGIN" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header Permissions-Policy "camera=(self), microphone=(self), geolocation=(self)" always;
add_header Content-Security-Policy "default-src 'self'; base-uri 'self'; script-src 'self' https://edge-consumer-static.azureedge.net https://cdn.onesignal.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https://edge-consumer-static.azureedge.net https://cdn.onesignal.com; connect-src 'self' wss://khr-itpc.egov.iq https://cdn.onesignal.com https://onesignal.com https://edge-consumer-static.azureedge.net https://maps.mail.ru https://overpass.kumi.systems https://overpass.private.coffee; media-src 'self' blob:; object-src 'none'; frame-ancestors 'self' https://khr-itpc.egov.iq; worker-src 'self' blob:; frame-src 'self'; form-action 'self'" always;
EOF

cat <<'EOF' > "$CONF_DIR/nginx.conf"
worker_processes auto;
worker_rlimit_nofile 65535;
pid /tmp/nginx.pid;
error_log /dev/stderr warn;

events {
    worker_connections 8192;
    multi_accept on;
    use epoll;
}

http {
    include       /usr/local/openresty/nginx/conf/mime.types;
    default_type  application/octet-stream;

    client_body_temp_path /tmp/nginx_client_body;
    proxy_temp_path       /tmp/nginx_proxy;
    fastcgi_temp_path     /tmp/nginx_fastcgi;
    uwsgi_temp_path       /tmp/nginx_uwsgi;
    scgi_temp_path        /tmp/nginx_scgi;

    server_tokens off;
    more_clear_headers Server;
    sendfile on;
    tcp_nopush on;
    tcp_nodelay on;
    keepalive_timeout 65;
    keepalive_requests 1000;
    reset_timedout_connection on;
    types_hash_max_size 2048;

    open_file_cache max=4096 inactive=60s;
    open_file_cache_valid 30s;
    open_file_cache_min_uses 2;
    open_file_cache_errors on;

    # ضغط Brotli + Gzip لتقليص الحزم بنسبة 70%-80%
    brotli on;
    brotli_comp_level 5;
    brotli_min_length 1024;
    brotli_types
        text/plain
        text/css
        text/xml
        application/json
        application/javascript
        application/x-javascript
        application/xml
        application/octet-stream
        image/svg+xml
        font/woff
        font/woff2;

    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_min_length 1024;
    gzip_buffers 16 8k;
    gzip_types
        text/plain
        text/css
        text/xml
        application/json
        application/javascript
        application/x-javascript
        application/xml
        application/octet-stream
        image/svg+xml
        font/woff
        font/woff2;

    access_log off;

    map $http_x_forwarded_host $effective_host {
        default $http_x_forwarded_host;
        ""      $http_host;
    }

    map $effective_host $app_root {
        default     /srv/main;
        ~*band      /srv/band;
    }

    server {
        listen 3001 default_server backlog=8192 reuseport;
        server_name _;

        root $app_root;
        index index.html;

        # 1. مسار /band الفرعي
        location = /band {
            return 301 /band/;
        }
        location ^~ /band/ {
            alias /srv/band/;
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
            try_files $uri $uri/ /band/index.html;
        }

        # 2. نماذج الذكاء الاصطناعي (face-api بما فيها ملفات -shard1 بلا امتداد) -> كاش سنة كاملة
        location ^~ /models/ {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "public, max-age=31536000, immutable" always;
            try_files $uri =404;
        }

        # 3. أصول Vite المرقّمة بالهاش (/assets/*) -> كاش سنة كاملة
        location ^~ /assets/ {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "public, max-age=31536000, immutable" always;
            try_files $uri =404;
        }

        # 4. مدخل الكيوسك المعزول /kiosk و /kiosk/*
        location = /kiosk {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
            try_files /kiosk/index.html =404;
        }
        location ^~ /kiosk/ {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
            try_files $uri /kiosk/index.html;
        }

        # 5. الملفات الثابتة الأخرى (أيقونات، خطوط، صور، manifest، صوت)
        location ~* \.(?:js|css|woff2|woff|ttf|png|jpg|jpeg|webp|svg|ico|webmanifest|mp4|bin|json|wav|mp3)$ {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "public, max-age=604800, immutable" always;
            try_files $uri =404;
        }

        # 6. أي ملف بامتداد غير موجود -> 404
        location ~* /[^/]+\.[^/]+$ {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
            try_files $uri =404;
        }

        # 7. بقية مسارات SPA -> index.html بدون كاش
        location / {
            include /etc/inftele-nginx/security-headers.conf;
            add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
            add_header Pragma "no-cache" always;
            add_header Expires "0" always;
            try_files $uri $uri/ /index.html;
        }
    }
}
EOF

echo "=== 1) اختبار صحة إعدادات OpenResty Nginx قبل التبديل ==="
MUID=$(id -u muslim)
MGID=$(id -g muslim)
docker run --rm \
  --user "${MUID}:${MGID}" \
  -v "$CONF_DIR:/etc/inftele-nginx:ro" \
  -v "/home/muslim/inftelekarbala/dist:/srv/main:ro" \
  -v "/home/muslim/intkarbala/dist:/srv/band:ro" \
  --entrypoint /usr/local/openresty/nginx/sbin/nginx \
  kong/kong:3.9.1 \
  -t -c /etc/inftele-nginx/nginx.conf

echo "=== 2) إيقاف Python spa-server.service وتشغيل inftele-frontend-nginx ==="
sudo systemctl stop spa-server.service || true
sudo systemctl disable spa-server.service || true
docker rm -f inftele-frontend-nginx 2>/dev/null || true

docker run -d \
  --name inftele-frontend-nginx \
  --restart unless-stopped \
  --network host \
  --user "${MUID}:${MGID}" \
  --ulimit nofile=65535:65535 \
  -v "$CONF_DIR:/etc/inftele-nginx:ro" \
  -v "/home/muslim/inftelekarbala/dist:/srv/main:ro" \
  -v "/home/muslim/intkarbala/dist:/srv/band:ro" \
  --entrypoint /usr/local/openresty/nginx/sbin/nginx \
  kong/kong:3.9.1 \
  -g "daemon off;" -c /etc/inftele-nginx/nginx.conf

sleep 2
echo "=== 3) التحقق الحي من المنفذ 3001 والضغط والكاش والترويسات ==="
ss -tlnp | grep ":3001"
echo "--- Root HTML (gzip/br) ---"
curl -sI -H "Accept-Encoding: br, gzip" http://127.0.0.1:3001/ | grep -iE "HTTP/|Cache-Control|Strict-Transport|X-Frame|X-Content-Type|Content-Encoding|Server:"
echo "--- face-api shard1 cache check ---"
SHARD=$(ls /home/muslim/inftelekarbala/dist/models/face-api/*shard1 2>/dev/null | head -n 1 || true)
if [ -n "$SHARD" ]; then
  REL="${SHARD#/home/muslim/inftelekarbala/dist}"
  echo "Testing: $REL"
  curl -sI -H "Accept-Encoding: br, gzip" "http://127.0.0.1:3001${REL}" | grep -iE "HTTP/|Cache-Control|Content-Encoding"
fi
echo "--- /kiosk check ---"
curl -sI http://127.0.0.1:3001/kiosk | grep -iE "HTTP/|Cache-Control"
echo "--- Public HTTPS check ---"
curl -sI -k https://khr-itpc.egov.iq/ | grep -iE "HTTP/|Cache-Control|Strict-Transport|X-Content-Type" | head -n 10
echo "=== OPENRESTY FRONTEND DEPLOYED ==="
