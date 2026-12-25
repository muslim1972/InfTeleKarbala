#!/bin/bash
# D279 steps on the VPS. Usage: d279-db.sh rehearse|apply|functions
set -euo pipefail
cd "$(dirname "$0")"
PSQL="docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A"
one() { echo "begin; set local lock_timeout='5s'; set local statement_timeout='60s';"
        tr -d '\r' < 20261225080000_d279_leave_execution.sql | grep -vE '^(begin|commit);$'
        cat <<'Q'
select 'exposed: '||string_agg(proname, ', ' order by proname) from pg_proc where pronamespace='public'::regnamespace and proname like 'lvx\_%' and has_function_privilege('authenticated', oid, 'execute');
select 'anon functions: '||count(*) from pg_proc where pronamespace='public'::regnamespace and proname like 'lvx\_%' and has_function_privilege('anon', oid, 'execute');
select 'pending '||leave_type||': total '||count(*)||', in force '||count(*) filter (where public.lvx_counts(status,modification_type,starts_at))||', vested later '||count(*) filter (where effective_from is not null)||', waiting substitute '||count(*) filter (where substitute_status='pending') from public.leave_requests where status='pending' and leave_type in ('time_off','regular') group by leave_type;
select 'jobs: '||string_agg(jobname||' '||schedule, ', ') from cron.job where jobname like 'lvx\_%';
Q
        if [ "$1" = rollback ]; then cat <<'Q'
-- محاكاة داخل المعاملة نفسها ثم تراجع كامل: لا يُرسل تنبيه ولا يُخصم رصيد. لا تُطبع أسماء
select 'close now (must be 0): '||public.lvx_close();
select 'substitute timeouts handled: '||public.lvx_tick();
create or replace function public.rlv_today() returns date language sql stable set search_path to 'pg_catalog' as $$ select date '2027-01-01' $$;
select 'SIMULATED month end, approved: '||public.lvx_close();
select 'SIMULATED '||leave_type||' '||status||': '||count(*)||case when auto_approved_at is not null then ' (auto)' else '' end from public.leave_requests where leave_type in ('time_off','regular') and start_date between '2026-12-01' and '2026-12-31' and coalesce(is_mandatory,false)=false group by leave_type, status, auto_approved_at is not null, auto_approved_at order by 1;
select 'SIMULATED left pending: '||count(*) from public.leave_requests where status='pending' and leave_type in ('time_off','regular') and start_date between '2026-12-01' and '2026-12-31' and coalesce(is_mandatory,false)=false;
select 'SIMULATED failures: '||count(*) from public.system_notifications where metadata->>'dedup_key' like 'lvx_close_%';
Q
        fi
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
    for body in '{}' '{"ticket":"00000000-0000-4000-8000-000000000000"}'; do
      code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1/functions/v1/send-notification -H 'Content-Type: application/json' -d "$body"); echo "without valid ticket -> $code"; [ "$code" = 401 ]; done ;;
  *) echo "usage: $0 rehearse|apply|functions"; exit 2 ;;
esac
