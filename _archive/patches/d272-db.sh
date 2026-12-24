#!/bin/bash
# D272 database steps, run on the VPS. Usage: d272-db.sh rehearse|apply
set -euo pipefail
cd "$(dirname "$0")"
PSQL="docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q"
one() { echo "begin;"; tr -d '\r' < 20261225010000_d272_roster_time_off.sql | grep -vE '^(begin|commit);$'
        tr -d '\r' < 20261225020000_d272_morning_fixes.sql | grep -vE '^(begin|commit);$'; echo "$1;"; }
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
    echo "roster time-off requests after migration:"
    echo "select status, substitute_status, count(*) from public.leave_requests where leave_type='time_off' and public.tof_is_roster(user_id) group by 1,2 order by 1,2;" | $PSQL
    echo "applied" ;;
  *) echo "usage: $0 rehearse|apply"; exit 2 ;;
esac
