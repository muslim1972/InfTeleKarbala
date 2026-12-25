#!/bin/bash
# D284: ينشر send-notification وحدها، ويعيد السابقة تلقائياً إن فشل الفحص
set -euo pipefail
cd /home/muslim/d284
F=/home/muslim/inftelekarbala/supabase/docker/volumes/functions/send-notification/index.ts
[ "$(tr -d '\r' < "$F" | sha256sum | cut -d' ' -f1)" = "$1" ] || { echo 'live function is not the expected version'; exit 1; }
[ -f send-notification.prev.ts ] || cp "$F" send-notification.prev.ts
check() {
  docker restart supabase-edge-functions >/dev/null
  for i in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' supabase-edge-functions)" = healthy ] && break; sleep 2; done
  [ "$(docker inspect -f '{{.State.Health.Status}}' supabase-edge-functions)" = healthy ] || return 1
  for body in '{}' '{"ticket":"00000000-0000-4000-8000-000000000000"}' '{"check":"00000000-0000-4000-8000-000000000000"}'; do
    code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1/functions/v1/send-notification -H 'Content-Type: application/json' -d "$body"); echo "without login -> $code"; [ "$code" = 401 ] || return 1
  done
}
install -m 664 send-notification.ts "$F"
if check; then echo 'function deployed'; else echo 'FAILED, restoring'; install -m 664 send-notification.prev.ts "$F"; check || true; exit 1; fi
