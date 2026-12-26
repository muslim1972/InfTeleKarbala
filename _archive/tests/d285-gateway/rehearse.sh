#!/bin/bash
# D285: تمرين cutover.sh نفسه على مشروع compose معزول ومنفذ 127.0.0.1:18080. لا علاقة له بمشروع الإنتاج
set -uo pipefail; umask 077; T=/home/muslim/d285; mkdir -p $T/reh; cd $T/reh
docker inspect supabase-kong --format '{{range .Config.Env}}{{println .}}{{end}}' | grep '^KONG_PROXY_ACCESS_LOG=' > log.env; sed -i '/^KONG_PROXY_ACCESS_LOG=/d' ../env.supabase-kong; cat log.env >> ../env.supabase-kong
docker rm -f d285-kong d285-gateway >/dev/null 2>&1
cat > docker-compose.yml <<Y
name: d285-reh
services:
  kong:
    container_name: d285-kong
    image: kong:3.9.5
    pull_policy: never
    env_file: ["$T/env.supabase-kong"]
    environment: { KONG_NGINX_WORKER_PROCESSES: "2" }
    entrypoint: ["/bin/sh", "/home/kong/kong-entrypoint.sh"]
    volumes: ["$T/kong-entrypoint.sh:/home/kong/kong-entrypoint.sh:ro", "$T/kong.yml:/home/kong/temp.yml:ro"]
    ports: ["\${KONG_HTTP_PORT}:8000/tcp"]
    networks: { default: {}, iso: { aliases: [kong] } }
  supavisor: { image: "kong:3.9.5", pull_policy: never, profiles: [never], ports: ["127.0.0.1:18432:5432"] }
networks: { default: { name: d285-edge }, iso: { external: true, name: d285-net } }
Y
printf 'COMPOSE_FILE=docker-compose.yml\nKONG_HTTP_PORT=127.0.0.1:18080\n' > .env; cp .env env.orig; chmod 755 $T/gateway/cutover.sh
export DIR=$T/reh GATEWAY_DIR=$T/gateway BASE=http://127.0.0.1:18080 NET=d285-edge KONG=d285-kong GATEWAY_NAME=d285-gateway BACKUP=$T/reh/backup
/usr/local/bin/docker-compose up -d kong 2>&1 | tail -1; for i in $(seq 40); do [ "$(curl -s -m2 -o /dev/null -w '%{http_code}' $BASE/version.json)" = 200 ] && break; sleep .5; done
probe() { while :; do printf '%s %s\n' "$(date +%s%3N)" "$(curl -s -m 1 -o /dev/null -w '%{http_code}' $BASE/version.json)"; sleep .05; done; }
gap() { awk -v n="$1" '$2!=200{if(!a)a=$1;b=$1} END{printf "   انقطاع %s: %.1f ث\n",n,a?(b-a)/1000:0}' p.log; }
step() { probe > p.log & P=$!; sleep .5; bash $GATEWAY_DIR/cutover.sh $2; echo "   رمز الخروج $?"; sleep .5; kill $P; wait $P 2>/dev/null; gap "$1"; }
echo '# 1 تحويل'; step التحويل apply; docker ps --filter name=d285-kong --filter name=d285-gateway --format '   {{.Names}} [{{.Ports}}] {{.Status}}'; bash $GATEWAY_DIR/cutover.sh check
HIP=$(docker network inspect d285-edge --format '{{(index .IPAM.Config 0).Gateway}}'); curl -s -o /dev/null -H 'X-Forwarded-For: 6.6.6.6' -H 'X-Real-IP: 6.6.6.6' $BASE/version.json; sleep .5; echo "   العميل $HIP | البوابة $(docker inspect d285-gateway --format '{{(index .NetworkSettings.Networks "d285-edge").IPAddress}}') | آخر سطر في سجل Kong:"; docker logs --timestamps d285-kong 2>&1 | grep 'GET /version.json' | tail -1 | cut -c1-140
docker logs --timestamps d285-kong 2>&1 | python3 -c "
import re,sys
A=re.compile(rb'^([0-9T:-]{19})\.\d+Z \S+ - \S+ \[[^\]]+\] \"[A-Z]+ [^\"]+ HTTP/[0-9.]+\" ([1-5]\d\d) ');n=sum(bool(A.match(l)) for l in sys.stdin.buffer);print('   أسطر يقرؤها نمط monitor-traffic.py:',n)"
echo '# 2 تراجع'; step التراجع rollback; cmp .env env.orig && echo '   .env عاد كما كان'; docker ps -a --filter name=d285-kong --filter name=d285-gateway --format '   {{.Names}} [{{.Ports}}]'
echo '# 3 إعداد لا يقرؤه nginx: يجب ألا يتوقف شيء'; rm -rf $T/reh/bad; cp -r $T/gateway $T/reh/bad; echo 'broken;' >> $T/reh/bad/nginx.conf; GATEWAY_DIR=$T/reh/bad step 'إعداد معطوب' apply; cmp .env env.orig && echo '   .env لم يتغير'
echo '# 4 إعداد صالح لكنه لا يصل إلى Kong: يجب أن يتراجع وحده'; cp $T/gateway/nginx.conf $T/reh/bad/nginx.conf; sed -i 's/kong:8000/kong:9999/' $T/reh/bad/nginx.conf; GATEWAY_DIR=$T/reh/bad step 'تحويل فاشل' apply | grep -v '^{'; cmp .env env.orig && echo '   .env عاد كما كان'; echo "   الخدمة: $(curl -s -o /dev/null -w '%{http_code}' $BASE/version.json)"
