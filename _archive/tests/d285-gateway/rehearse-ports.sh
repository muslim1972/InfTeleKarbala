#!/bin/bash
# D285: تمرين ports وports-undo بمعزل. كل المنافذ على 127.0.0.1 أو docker0 فقط
set -uo pipefail; umask 077; T=/home/muslim/d285; cd $T; SD=/home/muslim/inftelekarbala; mkdir -p reh front; python3 mkenv.py
cp $SD/nginx-frontend/{nginx,security-headers}.conf front/; sed -i 's/listen 3001 /listen 172.17.0.1:13001 /' front/nginx.conf; cp front/nginx.conf front.orig; chmod 755 front gateway; chmod 644 front/* gateway/*
sed 's#http://172.17.0.1:3001/#http://172.17.0.1:13001/#' $SD/supabase/docker/volumes/api/kong.yml > kong.yml; cp $SD/supabase/docker/volumes/api/kong-entrypoint.sh .; chmod 644 kong.yml; chmod 755 kong-entrypoint.sh
docker run -d --name d285-front --network host -v $T/front:/etc/inftele-nginx:ro -v /home/muslim/intkarbala/dist:/srv/band:ro -v $SD/dist:/srv/main:ro --entrypoint /usr/local/openresty/nginx/sbin/nginx kong/kong:3.9.1 -g 'daemon off;' -c /etc/inftele-nginx/nginx.conf >/dev/null
docker run -d --name d285-ntfy --network none --entrypoint sleep kong:3.9.5 300 >/dev/null
cat > reh/docker-compose.yml <<Y
name: d285-reh
services:
  kong: { container_name: d285-kong, image: "kong:3.9.5", pull_policy: never, env_file: ["$T/env.supabase-kong"], entrypoint: ["/bin/sh", "/home/kong/kong-entrypoint.sh"], volumes: ["$T/kong-entrypoint.sh:/home/kong/kong-entrypoint.sh:ro", "$T/kong.yml:/home/kong/temp.yml:ro"], ports: ["\${KONG_HTTP_PORT}:8000/tcp"] }
  supavisor: { container_name: d285-pooler, image: "kong:3.9.5", pull_policy: never, entrypoint: ["sleep", "300"], ports: ["127.0.0.1:18432:5432"] }
networks: { default: { name: d285-edge } }
Y
cd reh; printf 'COMPOSE_FILE=docker-compose.yml:%s/gateway/compose.gateway.yml\nKONG_HTTP_PORT=127.0.0.1:18080\nGATEWAY_DIR=%s/gateway\nGATEWAY_SUBNET=172.16.0.0/12\n' $T $T > .env
export DIR=$T/reh GATEWAY_DIR=$T/gateway BASE=http://127.0.0.1:18080 NET=d285-edge KONG=d285-kong GATEWAY_NAME=d285-gateway BACKUP=$T/reh/backup FRONT=d285-front FRONT_DIR=$T/front FRONT_PORT=13001 NTFY=d285-ntfy
COMPOSE_FILE=docker-compose.yml /usr/local/bin/docker-compose up -d supavisor >/dev/null 2>&1; /usr/local/bin/docker-compose up -d kong gateway >/dev/null 2>&1; sleep 5
show() { echo "   مستمعات الاختبار: $(ss -tln | grep -oE '[0-9.]+:(13001|18432|18080)' | sort -u | tr '\n' ' ') | ntfy: $(docker inspect d285-ntfy --format '{{.State.Status}}') | الموقع عبر البوابة: $(curl -s -o /dev/null -w '%{http_code}' $BASE/version.json)"; }
echo '# قبل'; show; echo '# ports'; bash $T/gateway/cutover.sh ports; echo "   خروج $?"; show; echo '# ports مرة ثانية'; bash $T/gateway/cutover.sh ports; echo "   خروج $?"
echo '# ports-undo'; bash $T/gateway/cutover.sh ports-undo; echo "   خروج $?"; show; cmp ../front/nginx.conf ../front.orig && echo '   إعداد الواجهة عاد بايتاً ببايت'
docker rm -f d285-front d285-ntfy d285-kong d285-gateway d285-pooler >/dev/null; docker network rm d285-edge >/dev/null; echo "بقايا: $(docker ps -aq --filter name=d285 | wc -l)"
