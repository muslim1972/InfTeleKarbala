#!/bin/bash
# D285: cutover.sh check|apply|rollback|ports|ports-undo . يعمل على الخادم داخل نافذة معتمدة فقط
# apply يعود وحده إلى الوضع السابق إذا فشل أي فحص. ports خطوة مستقلة بموافقة مستقلة
set -euo pipefail; umask 077
DIR=${DIR:-/home/muslim/inftelekarbala/supabase/docker}; export GATEWAY_DIR=${GATEWAY_DIR:-/home/muslim/inftelekarbala/gateway}
BASE=${BASE:-http://127.0.0.1}; NET=${NET:-supabase_default}; KONG=${KONG:-supabase-kong}; GW=${GATEWAY_NAME:-inftele-gateway}
B=${BACKUP:-/home/muslim/gateway-d285-backup}; DC=/usr/local/bin/docker-compose; F=docker-compose.yml:$GATEWAY_DIR/compose.gateway.yml
FRONT=${FRONT:-inftele-frontend-nginx}; FRONT_DIR=${FRONT_DIR:-/home/muslim/inftelekarbala/nginx-frontend}; FP=${FRONT_PORT:-3001}; NTFY=${NTFY:-hr-ntfy}
cd "$DIR"; mkdir -p "$B"
code() { curl -s -m 8 -o /dev/null -w '%{http_code}' "$@" || true; }
# يبدل قيمة COMPOSE_FILE في مكانها ويترك بقية .env كما هو. الوسيط الثاني اختياري: أسطر البوابة
set_env() { local t; t=$(mktemp "$DIR/.env.XXXX"); LINE="$1" awk '/^COMPOSE_FILE=/{print ENVIRON["LINE"];d=1;next} /^GATEWAY_(DIR|SUBNET)=/{next} {print} END{if(!d)print ENVIRON["LINE"]}' .env > "$t"; [ -z "${2:-}" ] || printf '%s\n' "$2" >> "$t"; chmod --reference=.env "$t"; mv "$t" .env; }
wait_up() { for _ in $(seq 40); do [ "$(code "$BASE/version.json")" = 200 ] && [ "$(code "$BASE/rest/v1/profiles")" = 401 ] && return 0; sleep .5; done; return 1; }
verify() { local bad=0 t; t() { [ "$1" = "$2" ] || { echo "✗ $3: $1 بدل $2"; bad=1; }; }
  t "$(code "$BASE/")" 200 الصفحة; t "$(code "$BASE/kiosk")" 200 الكيوسك; t "$(code "$BASE/band/")" 200 band; t "$(code "$BASE/sw.js")" 200 sw
  t "$(code "$BASE/rest/v1/profiles")" 401 "بيانات بلا مفتاح"; t "$(code -H 'Content-Type: application/json' -d '{"action":"refresh"}' "$BASE/functions/v1/mfa-session")" 401 mfa-session
  for p in /auth/v1/health /auth/v1/settings /graphql/v1 /pg/tables /storage/v1/status /functions/v1/none /.env; do t "$(code "$BASE$p")" 404 "$p"; done
  curl -sI -m 8 "$BASE/rest/v1/profiles" | grep -iE '^(server|via|x-kong|x-supabase|x-powered|www-auth)' && bad=1
  return $bad; }
rollback() { set_env "$(cat "$B/compose_file")"; docker rm -f "$GW" >/dev/null 2>&1 || true; COMPOSE_FILE=docker-compose.yml $DC up -d --no-deps kong >/dev/null 2>&1; wait_up; }
# ملفات الواجهة ملك root، فالتعديل من حاوية بلا شبكة. الربط على docker0 لأن Kong يصل عبر 172.17.0.1
front() { docker run --rm --user 0 --network none -e FP="$FP" -v "$FRONT_DIR:/c" --entrypoint sh kong/kong:3.9.1 -c "$1" && docker restart -t 2 "$FRONT" >/dev/null; for _ in $(seq 20); do [ "$(code "http://172.17.0.1:$FP/version.json")" = 200 ] && { wait_up; return; }; sleep .3; done; return 1; }
front_undo() { front 'cd /c; [ ! -f nginx.conf.bak-d285 ] || { cat nginx.conf.bak-d285 > nginx.conf; rm nginx.conf.bak-d285; }'; }
case ${1:-} in
 check) verify && echo '✓ الفحوص ناجحة' ;;
 apply)
  [ "$(docker inspect "$GW" --format x 2>/dev/null || true)" != x ] || { echo 'البوابة موجودة أصلاً'; exit 1; }
  docker image inspect kong/kong:3.9.1 >/dev/null; [ "$(code "$BASE/")" = 200 ]
  SUB=$(docker network inspect "$NET" --format '{{(index .IPAM.Config 0).Subnet}}')
  grep -E '^COMPOSE_FILE=' .env > "$B/compose_file" || echo COMPOSE_FILE=docker-compose.yml > "$B/compose_file"
  # الإعداد يُفحص بالصورة والشبكة نفسيهما قبل إيقاف أي شيء
  docker run --rm --network "$NET" --user 1001:1001 --read-only --tmpfs /tmp:mode=1777 -v "$GATEWAY_DIR:/etc/gateway:ro" --entrypoint /usr/local/openresty/nginx/sbin/nginx kong/kong:3.9.1 -t -e stderr -c /etc/gateway/nginx.conf >"$B/nginx-test.txt" 2>&1 || { tail -3 "$B/nginx-test.txt"; echo '✗ إعداد البوابة غير صالح؛ لم يتغير شيء'; exit 1; }
  T=$(date +%Y%m%d-%H%M%S); cp -p docker-compose.yml "$B/docker-compose.yml.$T"; cp -p .env "$B/env.$T"; docker logs "$KONG" 2>&1 | gzip > "$B/kong-log.$T.gz"
  set_env "COMPOSE_FILE=$F" "GATEWAY_DIR=$GATEWAY_DIR"$'\n'"GATEWAY_SUBNET=$SUB"
  $DC config -q || { set_env "$(cat "$B/compose_file")"; echo 'الإعداد غير صالح؛ لم يتغير شيء'; exit 1; }
  S=$(date +%s%N)
  if $DC up -d --no-deps kong >/dev/null 2>&1 && $DC up -d --no-deps gateway >/dev/null 2>&1 && wait_up && verify; then echo "✓ تم التحويل خلال $((($(date +%s%N)-S)/1000000))ms"
  else echo '✗ فشل التحويل؛ أعود إلى الوضع السابق'; docker logs --tail 5 "$GW" 2>&1 || true; rollback && echo '✓ عاد الوضع السابق'; exit 1; fi ;;
 ports) # بعد نجاح apply ومراقبته: 5432 و6543 تُلغى، 3001 داخلي، وntfy (8080، بلا مشتركين) تتوقف دون حذف
  docker inspect "$GW" --format x >/dev/null; [ ! -e "$FRONT_DIR/nginx.conf.bak-d285" ] || { echo 'نُفذت سابقاً'; exit 1; }
  $DC up -d --no-deps supavisor >/dev/null 2>&1
  front 'cd /c; cp -p nginx.conf nginx.conf.bak-d285; sed -i "s/listen [0-9.:]*$FP default_server\(.*\)/listen 172.17.0.1:$FP default_server\1\n        listen 127.0.0.1:$FP default_server\1/" nginx.conf' || { echo '✗ الواجهة لم تستجب؛ أعيد ربطها السابق'; front_undo; exit 1; }
  docker stop "$NTFY" >/dev/null; echo '✓ أُغلقت المنافذ' ;;
 ports-undo) docker start "$NTFY" >/dev/null; front_undo && COMPOSE_FILE=docker-compose.yml $DC up -d --no-deps supavisor >/dev/null 2>&1 && echo '✓ أُعيدت المنافذ' ;;
 rollback) S=$(date +%s%N); rollback; echo "✓ عاد الوضع السابق خلال $((($(date +%s%N)-S)/1000000))ms" ;;
 *) echo 'cutover.sh check|apply|rollback|ports|ports-undo'; exit 2 ;;
esac
