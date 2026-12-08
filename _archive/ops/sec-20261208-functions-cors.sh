#!/bin/bash
# OPS: استبدال '*' في Access-Control-Allow-Origin بالدوال الطرفية بنطاق الوزارة الرسمي
set -e
FDIR=/home/muslim/inftelekarbala/supabase/docker/volumes/functions
for fn in bulk-create-users admin-sync-auth gis-overpass send-notification; do
  F="$FDIR/$fn/index.ts"
  if [ -f "$F" ]; then
    [ -f "$F.bak-20261208-sec" ] || cp "$F" "$F.bak-20261208-sec"
    sed -i "s/'Access-Control-Allow-Origin': '\*'/'Access-Control-Allow-Origin': 'https:\/\/khr-itpc.egov.iq'/g" "$F"
    echo "Updated $fn"
  fi
done
docker restart supabase-edge-functions >/dev/null
sleep 4
docker ps --filter name=supabase-edge-functions --format '{{.Names}}\t{{.Status}}'
grep -rn 'Access-Control-Allow-Origin' "$FDIR" | grep -v 'bak-20261208'
