#!/bin/bash
# D280 steps on the VPS. Usage: d280-db.sh rehearse|apply|functions
set -euo pipefail
cd "$(dirname "$0")"
PSQL="docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A"
one() { echo "begin; set local lock_timeout='5s'; set local statement_timeout='60s';"
        tr -d '\r' < 20261225090000_d280_push_result.sql | grep -vE '^(begin|commit);$'
        cat <<'Q'
select 'result column: '||count(*) from information_schema.columns where table_schema='public' and table_name='push_log' and column_name='result';
select r||' may execute: '||has_function_privilege(r,'public.push_result(uuid,jsonb)','execute') from unnest(array['anon','authenticated','service_role']) r;
select 'empty call (must be 0): '||public.push_result(gen_random_uuid(),'[]');
Q
        echo "$1;"; }
case "${1:-}" in
  rehearse)
    umask 077; f="backup-$(date +%Y%m%d-%H%M%S).sql.gz"
    docker exec supabase-db pg_dump -U supabase_admin -d postgres -n public | gzip > "$f"
    gzip -t "$f"; [ "$(stat -c %s "$f")" -gt 100000 ] || { echo "backup too small"; exit 1; }
    echo "backup: $PWD/$f ($(du -h "$f" | cut -f1))"
    one rollback | $PSQL; echo "rehearsal OK, nothing changed" ;;
  apply)
    ls backup-*.sql.gz >/dev/null
    one commit | $PSQL
    echo "applied" ;;
  functions)
    P=/home/muslim/inftelekarbala/supabase/docker/volumes/functions
    [ -f fn-backup/send-notification.ts ] || { mkdir -p fn-backup; cp $P/send-notification/index.ts fn-backup/send-notification.ts; }
    install -m 664 send-notification.ts $P/send-notification/index.ts
    docker restart supabase-edge-functions >/dev/null
    for i in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' supabase-edge-functions)" = healthy ] && break; sleep 2; done
    docker inspect -f 'edge: {{.State.Health.Status}}' supabase-edge-functions
    for body in '{}' '{"ticket":"00000000-0000-4000-8000-000000000000"}' '{"check":"00000000-0000-4000-8000-000000000000"}'; do
      code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1/functions/v1/send-notification -H 'Content-Type: application/json' -d "$body"); echo "without login -> $code"; [ "$code" = 401 ]; done ;;
  *) echo "usage: $0 rehearse|apply|functions"; exit 2 ;;
esac
