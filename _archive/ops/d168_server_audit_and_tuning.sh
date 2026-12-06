#!/usr/bin/env bash
# =====================================================================
# D168: تشخيص وضبط الخادم لذروة 2,000 مستخدم متزامن (منع خطأ Safari TLS)
# يُنفذ على VPS (10.56.3.3) بصلاحية sudo عند فحص وتهيئة Nginx و Linux و Postgres
# =====================================================================
set -euo pipefail

echo "=== 1) فحص الموارد والحدود الحالية ==="
nproc
free -h
uptime
ulimit -n
sysctl net.core.somaxconn net.ipv4.tcp_max_syn_backlog net.ipv4.ip_local_port_range 2>/dev/null || true

echo "=== 2) فحص أخطاء Nginx حول ساعات الذروة (TLS / worker_connections / limit_conn) ==="
grep -E "worker_connections|limiting|SSL_do_handshake|upstream timed out|connect\(\) failed" /var/log/nginx/error.log 2>/dev/null | tail -n 50 || true

echo "=== 3) فحص إعدادات PostgreSQL الحالية ==="
docker exec supabase-db psql -U postgres -d postgres -c "
SHOW max_connections;
SHOW shared_buffers;
SHOW work_mem;
SHOW effective_cache_size;
SELECT state, count(*) FROM pg_stat_activity GROUP BY state;
"

echo "=== 4) التوصيات المعمارية الملزمة لملف /etc/nginx/nginx.conf و site config ==="
cat <<'EOF'
# أ) في /etc/nginx/nginx.conf (المستوى الأعلى و events):
worker_processes auto;
worker_rlimit_nofile 65535;
events {
    worker_connections 8192;
    multi_accept on;
    use epoll;
}

# ب) في كتلة http (تحصين TLS لـ Safari iOS ومنع قطع الاتصال في الذروة):
ssl_protocols TLSv1.2 TLSv1.3;
ssl_session_cache shared:SSL:50m;
ssl_session_timeout 1d;
ssl_session_tickets off;
keepalive_timeout 65;
keepalive_requests 1000;
reset_timedout_connection on;

# ج) في كتلة server لموقع khr-itpc.egov.iq (تخزين نماذج face-api والملفات الثابتة سنة كاملة):
location /models/ {
    expires 1y;
    add_header Cache-Control "public, max-age=31536000, immutable";
    access_log off;
}
location /assets/ {
    expires 1y;
    add_header Cache-Control "public, max-age=31536000, immutable";
    access_log off;
}
# تنبيه حرج: إذا كان الموظفون يتصلون من شبكة Wi-Fi واحدة (NAT IP مشترك)،
# تأكد أن limit_conn / limit_req على المسار الرئيسي لا يقل عن 500-1000 اتصال/IP،
# وإلا سيقطع Nginx مصافحة TLS لـ Safari iOS في ساعة الذروة!

# د) في /etc/sysctl.d/99-inftele-peak.conf:
net.core.somaxconn = 16384
net.ipv4.tcp_max_syn_backlog = 16384
net.ipv4.ip_local_port_range = 10240 65535
net.ipv4.tcp_tw_reuse = 1
EOF
