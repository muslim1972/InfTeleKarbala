#!/bin/bash
# D276 database steps, run on the VPS. Usage: d276-db.sh rehearse|apply
set -euo pipefail
cd "$(dirname "$0")"
PSQL="docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A"
one() { echo "begin; set local lock_timeout='5s'; set local statement_timeout='60s';"
        tr -d '\r' < 20261225060000_d276_full_push_name_lock.sql | grep -vE '^(begin|commit);$'
        cat <<'Q'
select 'exposed: '||string_agg(proname, ', ' order by proname) from pg_proc where pronamespace='public'::regnamespace and proname ~ '^(leave_label|leave_brief|push_|guard_full)' and has_function_privilege('authenticated', oid, 'execute');
select 'anon functions: '||count(*) from pg_proc where pronamespace='public'::regnamespace and proname ~ '^(leave_label|leave_brief|push_|guard_full)' and has_function_privilege('anon', oid, 'execute');
select 'policies: '||string_agg(polrelid::regclass||'.'||polname||' ['||polcmd::text||']', ', ') from pg_policy where polrelid in ('public.conversations'::regclass,'public.messages'::regclass,'public.hr_audio_calls'::regclass);
Q
        if [ "$1" = rollback ]; then cat <<'Q'
-- على طلبات حقيقية داخل المعاملة نفسها ثم تراجع كامل. لا تُطبع أسماء
select 'brief: '||replace(public.leave_brief(l.id::text, gen_random_uuid()), p.full_name, '<الموظف>') from (select distinct on (leave_type, time_off_subtype) * from public.leave_requests order by leave_type, time_off_subtype, created_at desc) l join public.profiles p on p.id=l.user_id;
select 'null briefs: '||count(*) from public.leave_requests where public.leave_brief(id::text, user_id) is null;
select set_config('request.jwt.claim.sub', (select id::text from public.profiles where admin_role='developer' limit 1), true) is not null;
set local role authenticated;
do $$ begin update public.profiles set full_name='x' where id=auth.uid(); raise exception 'STILL OPEN'; exception when insufficient_privilege then raise notice 'own name locked, even for developer: %', sqlerrm; end $$;
do $$ begin update public.profiles set full_name=full_name||' ' where id=auth.uid(); raise notice 'unchanged name saves fine'; end $$;
reset role;
select set_config('request.jwt.claim.sub', (select id::text from public.profiles where admin_role is null and role='user' and governorate='karbala' and is_retired is not true limit 1), true) is not null;
set local role authenticated;
do $$ begin update public.profiles set full_name='x' where id=auth.uid(); raise exception 'STILL OPEN'; exception when insufficient_privilege then raise notice 'employee name locked'; end $$;
reset role;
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
  *) echo "usage: $0 rehearse|apply"; exit 2 ;;
esac
