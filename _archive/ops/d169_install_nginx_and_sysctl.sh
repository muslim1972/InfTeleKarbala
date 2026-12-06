#!/usr/bin/env bash
# =====================================================================
# D169 (Stage 1): استبدال Python spa_server.py بخادم Nginx 1.24 صناعي
# + ضبط نواة Linux (sysctl) لذروة 2,000 مستخدم متزامن
# =====================================================================
set -euo pipefail

echo "=== 1) تطبيق إعدادات نواة Linux (sysctl) ==="
cat <<'EOF' | sudo tee /etc/sysctl.d/99-inftele-peak.conf >/dev/null
net.core.somaxconn = 16384
net.ipv4.tcp_max_syn_backlog = 16384
net.ipv4.ip_local_port_range = 10240 65535
net.ipv4.tcp_tw_reuse = 1
fs.file-max = 2097152
EOF
sudo sysctl --system | grep -E "somaxconn|syn_backlog|local_port_range|tcp_tw_reuse|file-max" || true

echo "=== 2) تثبيت Nginx 1.24 ==="
if ! command -v nginx >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx
fi
nginx -v

echo "=== 3) كتابة ملف الترويسات الأمنية الموحد (حفاظاً على سجل ZAP و OPS-04 15/15) ==="
sudo mkdir -p /etc/nginx/snippets
cat <<'EOF' | sudo tee /etc/nginx/snippets/inftele-security-headers.conf >/dev/null
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "SAMEORIGIN" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header Permissions-Policy "camera=(self), microphone=(self), geolocation=(self)" always;
add_header Content-Security-Policy "default-src 'self'; base-uri 'self'; script-src 'self' https://edge-consumer-static.azureedge.net https://cdn.onesignal.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https://edge-consumer-static.azureedge.net https://cdn.onesignal.com; connect-src 'self' wss://khr-itpc.egov.iq https://cdn.onesignal.com https://onesignal.com https://edge-consumer-static.azureedge.net https://maps.mail.ru https://overpass.kumi.systems https://overpass.private.coffee; media-src 'self' blob:; object-src 'none'; frame-ancestors 'self' https://khr-itpc.egov.iq; worker-src 'self' blob:; frame-src 'self'; form-action 'self'" always;
EOF

echo "=== 4) كتابة /etc/nginx/nginx.conf المضبوط لذروة 2,000+ مستخدم ==="
sudo cp -n /etc/nginx/nginx.conf /etc/nginx/nginx.conf.bak 2>/dev/null || true
cat <<'EOF' | sudo tee /etc/nginx/nginx.conf >/dev/null
user muslim;
worker_processes auto;
worker_rlimit_nofile 65535;
pid /run/nginx.pid;
error_log /var/log/nginx/error.log warn;

events {
    worker_connections 8192;
    multi_accept on;
    use epoll;
}

http {
    include       /etc/nginx/mime.types;
    default_type  application/octet-stream;

    server_tokens off;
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

    # ضغط Gzip يقلص حجم حزم JS و CSS والنماذج بنسبة ~70-75%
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
        application/xml+rss
        application/octet-stream
        image/svg+xml
        font/woff
        font/woff2;

    access_log off;

    include /etc/nginx/conf.d/*.conf;
}
EOF

echo "=== 5) إعداد موقع InfTeleKarbala + Band + Kiosk على المنفذ 3001 ==="
sudo rm -f /etc/nginx/sites-enabled/default /etc/nginx/conf.d/default.conf
cat <<'EOF' | sudo tee /etc/nginx/conf.d/inftelekarbala.conf >/dev/null
map $http_x_forwarded_host $effective_host {
    default $http_x_forwarded_host;
    ""      $http_host;
}

map $effective_host $app_root {
    default     /home/muslim/inftelekarbala/dist;
    ~*band      /home/muslim/intkarbala/dist;
}

server {
    listen 3001 default_server backlog=8192 reuseport;
    listen [::]:3001 default_server backlog=8192 reuseport;
    server_name _;

    root $app_root;
    index index.html;

    # 1. مسار /band الفرعي -> تطبيق intkarbala
    location = /band {
        return 301 /band/;
    }
    location ^~ /band/ {
        alias /home/muslim/intkarbala/dist/;
        include /etc/nginx/snippets/inftele-security-headers.conf;
        add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
        try_files $uri $uri/ /band/index.html;
    }

    # 2. نماذج الذكاء الاصطناعي (face-api بما فيها ملفات -shard1 بدون امتداد!) -> كاش سنة كاملة immutable
    location ^~ /models/ {
        include /etc/nginx/snippets/inftele-security-headers.conf;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        try_files $uri =404;
    }

    # 3. أصول Vite المرقّمة بالهاش (/assets/*) -> كاش سنة كاملة immutable
    location ^~ /assets/ {
        include /etc/nginx/snippets/inftele-security-headers.conf;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        try_files $uri =404;
    }

    # 4. مدخل الكيوسك المعزول /kiosk و /kiosk/*
    location = /kiosk {
        include /etc/nginx/snippets/inftele-security-headers.conf;
        add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
        try_files /kiosk/index.html =404;
    }
    location ^~ /kiosk/ {
        include /etc/nginx/snippets/inftele-security-headers.conf;
        add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
        try_files $uri /kiosk/index.html;
    }

    # 5. الملفات الثابتة الأخرى في الجذر (أيقونات، خطوط، صور، manifest)
    location ~* \.(?:js|css|woff2|woff|ttf|png|jpg|jpeg|webp|svg|ico|webmanifest|mp4|bin|json|wav|mp3)$ {
        include /etc/nginx/snippets/inftele-security-headers.conf;
        add_header Cache-Control "public, max-age=604800, immutable" always;
        try_files $uri =404;
    }

    # 6. أي ملف بامتداد غير موجود -> 404 (بدلاً من إرجاع HTML)
    location ~* /[^/]+\.[^/]+$ {
        include /etc/nginx/snippets/inftele-security-headers.conf;
        add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
        try_files $uri =404;
    }

    # 7. بقية مسارات SPA -> index.html بدون كاش
    location / {
        include /etc/nginx/snippets/inftele-security-headers.conf;
        add_header Cache-Control "no-cache, no-store, must-revalidate, max-age=0" always;
        add_header Pragma "no-cache" always;
        add_header Expires "0" always;
        try_files $uri $uri/ /index.html;
    }
}
EOF

echo "=== 6) ضبط LimitNOFILE لخدمة Nginx في systemd ==="
sudo mkdir -p /etc/systemd/system/nginx.service.d
cat <<'EOF' | sudo tee /etc/systemd/system/nginx.service.d/limits.conf >/dev/null
[Service]
LimitNOFILE=65535
EOF
sudo systemctl daemon-reload

echo "=== 7) التحقق من صحة إعدادات Nginx قبل التبديل ==="
sudo nginx -t

echo "=== 8) تبديل فوري من Python spa-server.service إلى Nginx 1.24 على المنفذ 3001 ==="
sudo systemctl stop spa-server.service
sudo systemctl disable spa-server.service
sudo systemctl enable nginx
sudo systemctl restart nginx

echo "=== 9) التحقق الفوري من الاستماع والأداء والكاش والضغط ==="
ss -tlnp | grep ":3001"
curl -sI -H "Accept-Encoding: gzip" http://127.0.0.1:3001/ | grep -iE "HTTP/|Cache-Control|Strict-Transport|X-Frame|X-Content-Type|Content-Encoding"
echo "--- face-api shard1 cache check ---"
SHARD=$(ls /home/muslim/inftelekarbala/dist/models/face-api/*shard1 2>/dev/null | head -n 1 || true)
if [ -n "$SHARD" ]; then
  REL="${SHARD#/home/muslim/inftelekarbala/dist}"
  curl -sI -H "Accept-Encoding: gzip" "http://127.0.0.1:3001${REL}" | grep -iE "HTTP/|Cache-Control|Content-Encoding|Content-Length"
fi
echo "--- /kiosk check ---"
curl -sI http://127.0.0.1:3001/kiosk | head -n 3
echo "=== STAGE 1 DONE ==="
