#!/bin/bash
# D275 database steps, run on the VPS. Usage: d275-db.sh rehearse|apply|functions
set -euo pipefail
cd "$(dirname "$0")"
PSQL="docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A"
one() { echo "begin; set local lock_timeout='5s'; set local statement_timeout='60s';"
        tr -d '\r' < 20261225050000_d275_chat_calls_push.sql | grep -vE '^(begin|commit);$'
        cat <<'Q'
select 'exposed: '||string_agg(proname, ', ' order by proname) from pg_proc where pronamespace='public'::regnamespace and proname ~ '^(chat_|call_|push_)' and has_function_privilege('authenticated', oid, 'execute');
select 'anon functions: '||count(*) from pg_proc where pronamespace='public'::regnamespace and proname ~ '^(chat_|call_|push_)' and has_function_privilege('anon', oid, 'execute');
select 'policies: '||string_agg(polrelid::regclass||'.'||polname||' ['||polcmd::text||']', ', ') from pg_policy where polrelid in ('public.conversations'::regclass,'public.messages'::regclass,'public.hr_audio_calls'::regclass);
Q
        if [ "$1" = rollback ]; then cat <<'Q'
-- موظف حقيقي له محادثة ثنائية، داخل المعاملة نفسها ثم تراجع كامل
create temp table t as select c.id conv, p.id me, x.o::uuid peer from public.conversations c cross join lateral jsonb_array_elements_text(c.participants) m(i)
  cross join lateral jsonb_array_elements_text(c.participants) x(o) join public.profiles p on p.id::text=m.i join public.profiles q on q.id::text=x.o
  where not c.is_group and jsonb_array_length(c.participants)=2 and x.o<>m.i and p.role='user' and p.admin_role is null and p.is_retired is not true and q.role in ('admin','user') and q.is_retired is not true order by c.updated_at desc limit 1;
grant select on t to authenticated, service_role;
select set_config('request.jwt.claim.sub', (select me::text from t), true) is not null;
set local role authenticated;
do $$ declare n int; begin insert into public.messages(conversation_id,sender_id,text) select conv,me,'rehearsal' from t; raise notice 'send works'; select count(*) into n from public.conversations; raise notice 'sees % conversations', n; end $$;
do $$ begin insert into public.messages(conversation_id,sender_id,text) select conv,peer,'x' from t; raise exception 'STILL OPEN'; exception when insufficient_privilege then raise notice 'impersonation blocked'; end $$;
do $$ begin update public.conversations set participants='[]'; raise exception 'STILL OPEN'; exception when insufficient_privilege then raise notice 'member change blocked'; end $$;
do $$ begin insert into public.hr_audio_calls(sender_id,recipient_id) select me,peer from t; raise exception 'STILL OPEN'; exception when insufficient_privilege then raise notice 'forged call blocked'; end $$;
do $$ begin perform public.push_flush((select me from t)); raise exception 'STILL OPEN'; exception when insufficient_privilege then raise notice 'browser cannot flush push'; end $$;
do $$ declare m uuid; begin perform public.mark_chat_read(conv) from t; select id into m from public.messages where text='rehearsal' limit 1; perform public.rpc_toggle_message_reaction(m,'👍'); perform public.call_start(conv) from t; raise notice 'read, reaction, call_start work'; end $$;
reset role;
set local role service_role;
do $$ declare r record; begin for r in select kind,count(*) n from public.push_flush((select me from t)) group by 1 loop raise notice 'push %: %', r.kind, r.n; end loop; end $$;
reset role;
select set_config('request.jwt.claim.sub', (select id::text from public.profiles where admin_role='biometric' and governorate='karbala' limit 1), true) is not null;
set local role authenticated;
do $$ begin perform public.get_or_create_supervisors_chat(); perform public.get_or_create_supervisors_chat(); raise notice 'supervisors chat works'; end $$;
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
  functions)
    P=/home/muslim/inftelekarbala/supabase/docker/volumes/functions
    [ -f fn-backup/send-notification.ts ] || { mkdir -p fn-backup; cp $P/send-notification/index.ts fn-backup/send-notification.ts; }
    mkdir -p $P/livekit-token
    install -m 664 send-notification.ts $P/send-notification/index.ts
    install -m 664 livekit-token.ts $P/livekit-token/index.ts
    docker restart supabase-edge-functions >/dev/null
    for i in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' supabase-edge-functions)" = healthy ] && break; sleep 2; done
    docker inspect -f 'edge: {{.State.Health.Status}}' supabase-edge-functions
    for f in send-notification livekit-token; do curl -s -m 20 -o /dev/null -w "$f without login -> %{http_code}\n" -X POST http://127.0.0.1:8000/functions/v1/$f -H 'Content-Type: application/json' -d '{}' || true; done ;;
  *) echo "usage: $0 rehearse|apply|functions"; exit 2 ;;
esac
