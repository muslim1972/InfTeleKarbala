#!/bin/bash
# D274 database steps, run on the VPS. Usage: d274-db.sh rehearse|apply
set -euo pipefail
cd "$(dirname "$0")"
PSQL="docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A"
one() { echo "begin; set local lock_timeout='5s'; set local statement_timeout='60s';"
        tr -d '\r' < 20261225040000_d274_notification_lockdown.sql | grep -vE '^(begin|commit);$'
        cat <<'Q'
select 'exposed to authenticated: '||string_agg(proname, ', ' order by proname) from pg_proc where proname like 'ntf\_%' and has_function_privilege('authenticated', oid, 'execute');
select 'exposed to anon: '||count(*) from pg_proc where proname like 'ntf\_%' and has_function_privilege('anon', oid, 'execute');
select 'policies: '||string_agg(polname||' ['||polcmd::text||']', ', ') from pg_policy where polrelid='public.system_notifications'::regclass;
Q
        if [ "$1" = rollback ]; then cat <<'Q'
-- هوية حقيقية داخل المعاملة نفسها، ثم تراجع كامل
select set_config('request.jwt.claim.sub', (select id::text from public.profiles where admin_role is null and role='user' and governorate='karbala' and coalesce(is_retired,false)=false limit 1), true) is not null;
set local role authenticated;
do $$ begin insert into public.system_notifications(recipient_id,type,title,content) values(auth.uid(),'x','x','x'); raise exception 'STILL OPEN';
 exception when insufficient_privilege then raise notice 'forged insert blocked'; end $$;
do $$ begin update public.system_notifications set metadata='{}' where recipient_id=auth.uid(); raise exception 'STILL OPEN';
 exception when insufficient_privilege then raise notice 'metadata edit blocked'; end $$;
do $$ declare n int; begin update public.system_notifications set is_read=true where recipient_id=auth.uid(); get diagnostics n=row_count; raise notice 'mark read works (% rows)', n; end $$;
do $$ begin perform public.ntf_roster_reminders(); raise exception 'STILL OPEN'; exception when insufficient_privilege then raise notice 'employee cannot trigger reminders'; end $$;
do $$ declare n int; begin select count(*) into n from public.ntf_attendance('morning_late', auth.uid(), 30, null); raise notice 'no punch today -> % notices', n; end $$;
reset role;
select set_config('request.jwt.claim.sub', (select id::text from public.profiles where admin_role='biometric' and governorate='karbala' limit 1), true) is not null;
set local role authenticated;
do $$ declare n int; m int; t timestamptz:=clock_timestamp(); begin select count(*) into n from public.ntf_roster_reminders();
 raise notice 'roster reminders: % sent in % ms', n, round(extract(epoch from clock_timestamp()-t)*1000); select count(*) into m from public.ntf_roster_reminders(); raise notice 'second call: %', m; end $$;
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
