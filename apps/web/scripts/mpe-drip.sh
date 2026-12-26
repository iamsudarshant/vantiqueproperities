#!/usr/bin/env bash
# Polite MPE import: every hour fetch pages until MPE refuses (HTTP 429), then media files until refused.
# Stops when every page is cached and no media is left. Log: data/raw/market/mpe-drip.log. Run: bash apps/web/scripts/mpe-drip.sh
LOG=/c/xampp/htdocs/VPapp/data/raw/market/mpe-drip.log
cd /c/xampp/htdocs/VPapp/apps/web || exit 1
sleep "${MPE_DRIP_START_DELAY:-0}"
for cycle in $(seq 1 400); do
  echo "=== cycle $cycle $(date -Is)" >> "$LOG"
  npm run --silent market:collect -- --source mpe --newest-first --max-pages 9000 --delay-s 10 --stop-on-first-refusal >> "$LOG" 2>&1
  pages_rc=$?
  npm run --silent mpe:media -- --max-files 300 --delay-s 10 >> "$LOG" 2>&1
  media_rc=$?
  if [ $pages_rc -eq 0 ] && [ $media_rc -eq 0 ] && tail -3 "$LOG" | grep -q "files queued 0"; then
    echo "=== finished $(date -Is)" >> "$LOG"; exit 0
  fi
  sleep 3600
done
