"""Read-only Kong baseline. Run on the VPS after a closed Baghdad peak.

python3 peak-report.py --date 2026-12-23 --period morning
python3 peak-report.py --date 2026-12-23 --period afternoon --exclude 2026-12-21
python3 peak-report.py --self-test

No requests, database access, log copies or P2 authorization. Output contains
only bounded categories and counts. A successful process can still report HOLD.
"""
import argparse
import ipaddress
import json
import re
import subprocess
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta, timezone
from threading import Timer


BAGHDAD = timezone(timedelta(hours=3))
START = {"morning": time(7, 45), "afternoon": time(14, 15)}
INCIDENTS = {date(2026, 12, 22)}  # TLS outage and reports of earlier edge failures
ACCESS = re.compile(
    rb'^(\S+) (\S+) \S+ \S+ \[[^\]]+\] "([A-Z]+) (\S+) HTTP/[0-9.]+" (\d{3}) '
)
FIELDS = ("requests", "password_ok", "attendance_ok", "ws101", "kiosk_page_ok",
          "kiosk_auth_ok", "401", "403", "429", "499", "5xx")


def window(day, period):
    start = datetime.combine(day, START[period], BAGHDAD)
    return start, start + timedelta(minutes=30)


def workdays(day, excluded):
    result = []
    while len(result) < 2:
        day -= timedelta(days=1)
        if day.weekday() not in (4, 5) and day not in excluded:
            result.append(day)
    return result


def service(path):
    if path == b"/rest/v1/rpc/submit_attendance_record_secure":
        return "attendance"
    if path == b"/functions/v1/kiosk-auth":
        return "kiosk_auth"
    if path in (b"/kiosk", b"/kiosk/", b"/kiosk/index.html"):
        return "kiosk_page"
    for kind in ("auth", "rest", "storage", "realtime", "functions"):
        if path.startswith(b"/" + kind.encode() + b"/"):
            return kind
    return "other"


def aggregate(lines, start):
    total, bins = Counter(), [Counter() for _ in range(6)]
    services = defaultdict(Counter)
    malformed = 0
    for line in lines:
        entry = ACCESS.match(line)
        if not entry:
            # Docker merges normal diagnostic lines with the access stream.
            if b' HTTP/' in line and b'] "' in line:
                malformed += 1
            continue
        stamp, source, method, target, status = entry.groups()
        try:
            # docker logs --timestamps emits UTC RFC3339Nano.
            second = datetime.fromisoformat(stamp[:19].decode("ascii")).replace(tzinfo=timezone.utc)
            address = ipaddress.ip_address(source.decode("ascii"))
        except (ValueError, UnicodeError):
            malformed += 1
            continue
        if source != b"172.27.1.1" and not address.is_global:
            continue
        index = int((second - start).total_seconds() // 300)
        if not 0 <= index < 6:
            continue
        path, _, query = target.partition(b"?")
        kind = service(path)
        code = int(status)
        keys = ["requests"]
        if 500 <= code < 600:
            keys.append("5xx")
        elif code in (401, 403, 429, 499):
            keys.append(str(code))
        elif code == 101 and kind == "realtime":
            keys.append("ws101")
        elif 200 <= code < 300:
            if method == b"POST" and kind in ("attendance", "kiosk_auth"):
                keys.append(kind + "_ok")
            if method == b"GET" and kind == "kiosk_page":
                keys.append("kiosk_page_ok")
            if (method == b"POST" and path == b"/auth/v1/token"
                    and b"grant_type=password" in query.split(b"&")):
                keys.append("password_ok")
        for counter in (total, bins[index], services[kind]):
            counter.update(keys)
    return {"date": start.date().isoformat(), "total": total, "bins": bins,
            "services": services, "unparsed": malformed}


def collect(day, period):
    start, end = window(day, period)
    args = ["docker", "logs", "--timestamps", "--since", str(int(start.timestamp())),
            "--until", str(int(end.timestamp())), "supabase-kong"]
    with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          stdin=subprocess.DEVNULL) as proc:
        timeout = Timer(45, proc.kill)
        timeout.start()
        try:
            result = aggregate(proc.stdout, start)
            if proc.wait() != 0:
                raise RuntimeError("log source unavailable")
            return result
        finally:
            timeout.cancel()


def compare(current, previous):
    reasons = []
    for sample in [current] + previous:
        if sample["unparsed"] or any(not b["requests"] for b in sample["bins"]):
            reasons.append("incomplete_or_quiet_" + sample["date"])
        for metric in ("password_ok", "attendance_ok", "ws101"):
            if not sample["total"][metric]:
                reasons.append("no_" + metric + "_" + sample["date"])
    if current["total"]["429"]:
        reasons.append("review_throttling")
    # A single whole-window rise already merits review. No assumption about
    # persistence, and no extrapolation when a service lacks a baseline.
    for kind, recent in current["services"].items():
        if not recent["5xx"]:
            continue
        base = sum((x["services"].get(kind, Counter()) for x in previous), Counter())
        if not base["requests"]:
            reasons.append("no_reference_" + kind)
        elif recent["5xx"] / recent["requests"] - base["5xx"] / base["requests"] > .005:
            reasons.append("5xx_delta_over_0.5pp_" + kind)
    return reasons


def report(day, period, excluded):
    start, end = window(day, period)
    if datetime.now(BAGHDAD) < end:
        return {"status": "HOLD", "reason": "window_not_finished", "end": end.isoformat()}
    current = collect(day, period)
    previous = [collect(d, period) for d in workdays(day, excluded)]
    reasons = compare(current, previous)
    if day in excluded or day.weekday() in (4, 5):
        reasons.append("incident_or_non_workday")
    return {
        "status": "HOLD" if reasons else "BASELINE_ONLY", "reasons": reasons,
        "start": start.isoformat(), "end_exclusive": end.isoformat(),
        "excluded_dates": sorted(d.isoformat() for d in excluded),
        "fields": FIELDS,
        "totals": {x["date"]: [x["total"][k] for k in FIELDS] for x in [current] + previous},
        "current_5min": [[b[k] for k in FIELDS] for b in current["bins"]],
        "current_services": {kind: [c[k] for k in FIELDS] for kind, c in current["services"].items()},
        "scope": "Kong access only. HTTP success does not prove persistence. No TLS, edge denials, "
                 "P95, P1 load, permissions, duplication or P2 approval."
    }


def self_test():
    day = date(2026, 12, 23)
    assert workdays(day, INCIDENTS) == [date(2026, 12, 21), date(2026, 12, 20)]
    assert workdays(date(2026, 12, 20), INCIDENTS)[0] == date(2026, 12, 17)
    start, end = window(day, "morning")
    assert start.astimezone(timezone.utc).hour == 4
    assert window(day, "afternoon")[1].hour == 14

    def row(at, target, code=200, source="172.27.1.1", method="POST"):
        stamp = at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000000000Z")
        return f'{stamp} {source} - - [test] "{method} {target} HTTP/1.1" {code} 90'.encode()

    log = [row(start + timedelta(minutes=5*i), "/auth/v1/token?grant_type=password&x=PRIVATE")
           for i in range(6)]
    log += [row(start, "/rest/v1/rpc/submit_attendance_record_secure", 201),
            row(start, "/realtime/v1/websocket", 101, method="GET"),
            row(start, "/kiosk", 200, method="GET"), row(end, "/", 503),
            row(start, "/auth/v1/token?grant_type=password", method="OPTIONS"),
            row(start, "/", 503, "127.0.0.1")]
    sample = aggregate(log, start)
    assert sample["total"] == Counter(requests=10, password_ok=6, ws101=1,
                                      attendance_ok=1, kiosk_page_ok=1)
    assert "PRIVATE" not in json.dumps(sample) and "172.27" not in json.dumps(sample)
    assert not compare(sample, [sample, sample])
    bad = aggregate(log + [row(start, "/auth/v1/token", 503), row(start, "/", 429)], start)
    assert "5xx_delta_over_0.5pp_auth" in compare(bad, [sample, sample])
    assert "review_throttling" in compare(bad, [sample, sample])
    assert compare(aggregate([], start), [sample, sample])
    print("PASS peak-report synthetic windows, scope, exclusions, privacy, HOLD")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", type=date.fromisoformat)
    parser.add_argument("--period", choices=START)
    parser.add_argument("--exclude", type=date.fromisoformat, action="append", default=[])
    parser.add_argument("--self-test", action="store_true")
    options = parser.parse_args()
    if options.self_test:
        self_test()
    elif options.date and options.period:
        try:
            print(json.dumps(report(options.date, options.period, INCIDENTS | set(options.exclude)),
                             separators=(",", ":")))
        except (OSError, RuntimeError, OverflowError, ValueError):
            print('{"status":"HOLD","reason":"log_source_unavailable"}')
            raise SystemExit(2)
    else:
        parser.error("supply --date and --period, or --self-test")
