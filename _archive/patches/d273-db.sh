#!/bin/bash
# D273 database steps, run on the VPS. Usage: d273-db.sh rehearse|apply
set -euo pipefail
cd "$(dirname "$0")"
PSQL="docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A"
one() { echo "begin;"; tr -d '\r' < 20261225030000_d273_regular_leave.sql | grep -vE '^(begin|commit);$'
        cat <<'Q'
select 'invoker functions touching leave_requests: '||coalesce(string_agg(proname, ', '), 'none') from pg_proc where pronamespace='public'::regnamespace and not prosecdef and prosrc ~* '(update|insert into)\s+(public\.)?leave_requests';
select 'pending regular: '||status||' '||substitute_status||' chain='||cardinality(approval_chain)||' n='||count(*) from public.leave_requests where leave_type='regular' and (status='pending' or modification_type='canceled') group by status,substitute_status,cardinality(approval_chain);
select 'finance '||g||': '||(f.manager_id is not null)||'/'||(f.deputy_id is not null) from unnest(array['karbala','babil','najaf','itpc_hq']) g, public.rlv_finance(g) f;
select 'exposed to authenticated: '||string_agg(proname, ', ' order by proname) from pg_proc where proname like 'rlv\_%' and has_function_privilege('authenticated', oid, 'execute');
select 'exposed to anon: '||count(*) from pg_proc where proname like 'rlv\_%' and has_function_privilege('anon', oid, 'execute');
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
  *) echo "usage: $0 rehearse|apply"; exit 2 ;;
esac
