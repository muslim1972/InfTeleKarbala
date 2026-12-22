"""D265. One aggregate evidence report. No customer data or production write."""
import argparse
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent
TZ = timezone(timedelta(hours=3))


def capture(args, stdin=None):
    return subprocess.run(args, text=True, capture_output=True, input=stdin,
                          timeout=170, check=True).stdout.strip()


def saved(start, end):
    # Both values are parsed timestamps, never caller-supplied SQL.
    sql = f"""
BEGIN READ ONLY;
SET LOCAL timezone = 'Asia/Baghdad';
SET LOCAL statement_timeout = '12s';
WITH movement AS (
 SELECT r.employee_id, x->>'device_id' LIKE 'kiosk-%' AS kiosk,
    CASE WHEN x->>'time' ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}T' THEN (x->>'time')::timestamptz END AS stamp
 FROM public.attendance_records r CROSS JOIN LATERAL jsonb_array_elements(
   CASE WHEN jsonb_typeof(r.raw_punches::jsonb)='array' THEN r.raw_punches::jsonb ELSE '[]'::jsonb END
 ) x
 WHERE r.created_at >= '{start.date()}'::date - 1 AND r.created_at < '{end.date()}'::date + 1
   AND coalesce(x->>'is_virtual','false') <> 'true' AND coalesce(x->>'notes','') NOT LIKE '%افتراضي%'
)
SELECT json_build_object('real',count(*),'kiosk',count(*) filter(where kiosk),
  'repeated_employee_timestamp',count(*)-count(distinct (employee_id,stamp)))
FROM movement WHERE stamp >= '{start.isoformat()}' AND stamp < '{end.isoformat()}';
ROLLBACK;
"""
    return json.loads(capture(['docker', 'exec', '-i', 'supabase-db', 'psql', '-X',
                              '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'], sql))


def evidence(day, period):
    result = json.loads(capture(['python3', '-B', str(ROOT / 'peak-report.py'),
                                '--date', day.isoformat(), '--period', period]))
    result['measured'] = datetime.now(TZ).isoformat()
    if 'start' not in result:
        return result
    start = datetime.fromisoformat(result['start'])
    end = datetime.fromisoformat(result['end_exclusive'])
    reasons = result['reasons']
    try:
        result['saved'] = saved(start, end)
        if result['saved']['repeated_employee_timestamp']:
            reasons.append('review_duplicate_timestamps')
        # Different clock boundaries, retries and business rejections can cause
        # a mismatch. Require review, never infer lost rows or repair them here.
        receipts = result['totals'][day.isoformat()][result['fields'].index('attendance_ok')]
        result['receipt_delta'] = receipts - result['saved']['real']
        if result['receipt_delta']:
            reasons.append('review_response_and_persistence_counts')
        if not result['saved']['real']:
            reasons.append('no_persisted_punch_evidence')
    except (ValueError, OSError, subprocess.SubprocessError):
        reasons.append('db_evidence_unavailable')
    try:
        response = capture(['curl', '-fsS', '--max-time', '4', '--unix-socket',
                            str(ROOT / 'run/gateway.sock'), 'http://khr-itpc.egov.iq/_p1/ready'])
        if json.loads(response) != {'mode': 'p1'}:
            reasons.append('preview_not_ready')
    except (ValueError, OSError, subprocess.SubprocessError):
        reasons.append('preview_not_ready')
    if reasons:
        result['status'] = 'HOLD'
    result['p2_authorized'] = False
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--date', type=date.fromisoformat, required=True)
    parser.add_argument('--period', choices=('morning', 'afternoon'), required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(evidence(args.date, args.period), separators=(',', ':')))
    except (KeyError, ValueError, OSError, subprocess.SubprocessError):
        print('{"status":"HOLD","reason":"evidence_unavailable","p2_authorized":false}')
        raise SystemExit(2)
