#!/bin/bash
# D285: حزمة معزولة ببيانات وهمية فقط. stack.sh up|gateway|down . بنية القاعدة بلا صفوفها، وأسرار مولدة، وشبكة بلا مخرج
set -euo pipefail; umask 077; T=/home/muslim/d285; N=d285-net; SD=/home/muslim/inftelekarbala/supabase/docker; cd $T
img() { docker inspect "$1" --format '{{.Config.Image}}'; }
run() { local n=$1 src=$2; shift 2; docker run -d --name d285-$n --network $N --env-file env.$src --cpus 1.5 "$@" >/dev/null; }
PSQL="docker exec -i d285-db psql -X -q -U supabase_admin"
case $1 in
 up)
  docker network create --internal $N >/dev/null
  python3 mkenv.py   # env.* من بيئة الخدمات بعد استبدال كل سر بقيمة مولدة
  # البنية فقط: --schema-only لا يقرأ أي صف
  docker exec supabase-db pg_dumpall -U supabase_admin --roles-only --no-role-passwords > roles.sql
  docker exec supabase-db pg_dump -U supabase_admin -d postgres --schema-only > schema.sql
  docker exec supabase-db pg_dump -U supabase_admin -d postgres --data-only -t auth.schema_migrations -t storage.migrations -t realtime.schema_migrations -t _realtime.schema_migrations > versions.sql
  docker volume create d285-pg >/dev/null; docker volume create d285-files >/dev/null; docker volume create d285-deno >/dev/null; docker volume create d285-conf >/dev/null
  docker run --rm --network none -v supabase_deno-cache:/s:ro -v d285-deno:/d --user 0 --entrypoint sh kong:3.9.5 -c 'cp -a /s/. /d/'
  docker run --rm --network none -v d285-files:/d --user 0 --entrypoint sh kong:3.9.5 -c 'chmod 777 /d'
  run db supabase-db --network-alias db --memory 1500m -v d285-pg:/var/lib/postgresql/data -v d285-conf:/etc/postgresql-custom "$(img supabase-db)" postgres -c config_file=/etc/postgresql/postgresql.conf -c cron.launch_active_jobs=off
  for i in $(seq 90); do docker logs d285-db 2>&1 | grep -q 'init process complete' && $PSQL -d postgres -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  $PSQL -d postgres < roles.sql > roles.log 2>&1 || true
  $PSQL -d template1 -c 'drop database postgres with (force)' -c 'create database postgres template template0'
  $PSQL -d postgres < schema.sql > schema.log 2>&1 || true
  $PSQL -d postgres < versions.sql >> schema.log 2>&1 || true
  grep -c ERROR schema.log || true; grep ERROR schema.log | sort | uniq -c | sort -rn | head -12 || true
  $PSQL -d postgres -v ON_ERROR_STOP=1 < passwords.sql
  $PSQL -d postgres -v ON_ERROR_STOP=1 < fixtures.sql
  $PSQL -d postgres -Atc "select 'جداول '||count(*) from pg_tables where schemaname='public'" -c "select 'دوال '||count(*) from pg_proc p join pg_namespace n on n.oid=pronamespace where nspname='public'" -c "select 'صفوف profiles '||count(*) from public.profiles"
  run auth supabase-auth --network-alias auth --memory 300m "$(img supabase-auth)"
  run rest supabase-rest --network-alias rest --memory 400m "$(img supabase-rest)" postgrest
  run imgproxy supabase-imgproxy --network-alias imgproxy --memory 300m -v d285-files:/var/lib/storage:ro "$(img supabase-imgproxy)"
  run storage supabase-storage --network-alias storage --memory 600m -v d285-files:/var/lib/storage "$(img supabase-storage)"
  run realtime realtime-dev.supabase-realtime --hostname realtime --network-alias realtime-dev.supabase-realtime --memory 700m "$(img realtime-dev.supabase-realtime)"
  # D286: نسخة من الدوال الحية، وفوقها ما في functions-new إن وُجد
  rm -rf fn; cp -r $SD/volumes/functions fn; if [ -d functions-new ]; then cp -r functions-new/. fn/; fi; chmod -R a+rX fn
  run functions supabase-edge-functions --network-alias functions --memory 700m -v $T/fn:/home/deno/functions:ro -v d285-deno:/root/.cache/deno "$(img supabase-edge-functions)" start --main-service /home/deno/functions/main
  mkdir -p fe; cp /home/muslim/inftelekarbala/nginx-frontend/*.conf fe/; sed -E 's/listen +127\.0\.0\.1:3001[^;]*;//; s/listen +172\.17\.0\.1:3001/listen 3001/' /home/muslim/inftelekarbala/nginx-frontend/nginx.conf > fe/nginx.conf; chmod 755 $T fe; chmod 644 fe/*
  docker run -d --name d285-frontend --network $N --network-alias frontend --memory 200m -v $T/fe:/etc/inftele-nginx:ro -v /home/muslim/intkarbala/dist:/srv/band:ro -v /home/muslim/inftelekarbala/dist:/srv/main:ro --entrypoint /usr/local/openresty/nginx/sbin/nginx kong/kong:3.9.1 -g 'daemon off;' -c /etc/inftele-nginx/nginx.conf >/dev/null
  sed 's#http://172.17.0.1:3001/#http://frontend:3001/#' $SD/volumes/api/kong.yml > kong.yml; cp $SD/volumes/api/kong-entrypoint.sh kong-entrypoint.sh; chmod 755 kong-entrypoint.sh; chmod 644 kong.yml
  SUB=$(docker network inspect $N --format '{{(index .IPAM.Config 0).Subnet}}')
  run kong supabase-kong --network-alias kong --memory 900m -e KONG_NGINX_WORKER_PROCESSES=2 -e KONG_TRUSTED_IPS=$SUB -e KONG_REAL_IP_HEADER=X-Real-IP -v $T/kong-entrypoint.sh:/home/kong/kong-entrypoint.sh:ro -v $T/kong.yml:/home/kong/temp.yml:ro --entrypoint /bin/sh "$(img supabase-kong)" /home/kong/kong-entrypoint.sh
  bash $T/stack.sh gateway; sleep 12; docker ps -a --filter name=d285- --format '{{.Names}} {{.Status}}' ;;
 gateway)
  docker rm -f d285-gateway >/dev/null 2>&1 || true
  chmod 755 gateway; chmod 644 gateway/*
  docker run -d --name d285-gateway --network $N --network-alias gateway --network-alias khr-itpc.egov.iq --user 1001:1001 --read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 512m --pids-limit 64 --tmpfs /tmp:size=256m,mode=1777,noexec,nosuid,nodev -e GATEWAY_LOGIN_LIMIT=${2:-measure} -e GATEWAY_PUBLIC_KEY=$(sed -n 's/^AK=//p' env.test) -v $T/gateway:/etc/gateway:ro --entrypoint /usr/local/openresty/nginx/sbin/nginx kong/kong:3.9.1 -e stderr -c /etc/gateway/nginx.conf -g 'daemon off;' >/dev/null; sleep 1; docker logs d285-gateway 2>&1 | tail -5 ;;
 test) shift; docker run --rm --name d285-client-$RANDOM --network $N --cpus 2 --memory 700m --env-file env.test -e NODE_PATH=/app/node_modules "$@" -v $T/test.mjs:/t/test.mjs:ro -v $T:/out --user 0 --entrypoint node "$(img supabase-storage)" /t/test.mjs ;;
 down)
  docker rm -f $(docker ps -aq --filter name=d285-) >/dev/null 2>&1 || true
  docker volume rm d285-pg d285-files d285-deno d285-conf >/dev/null 2>&1 || true; docker network rm $N d285-edge >/dev/null 2>&1 || true ;;
esac
