#!/bin/sh
set -eu

echo "[cardiobridge] applying database migrations..."
node /app/scripts/db-setup.mjs

if [ "${SEED_DEMO_CLINICIAN:-false}" = "true" ]; then
  echo "[cardiobridge] seeding demo clinician..."
  node /app/scripts/seed.mjs
fi

# Automated retention purge (PRD NFR: configurable retention, default 30 days).
# Runs once at boot and then every PURGE_INTERVAL_SECONDS (default 24 h); set to 0 to disable.
purge_interval="${PURGE_INTERVAL_SECONDS:-86400}"
case "$purge_interval" in
  ''|*[!0-9]*)
    echo "[cardiobridge] invalid PURGE_INTERVAL_SECONDS='$purge_interval'; using 86400"
    purge_interval=86400
    ;;
esac
if [ "$purge_interval" -gt 0 ]; then
  (
    while true; do
      node /app/scripts/purge-expired.mjs || echo "[cardiobridge] retention purge failed; will retry next interval"
      sleep "$purge_interval"
    done
  ) &
  echo "[cardiobridge] retention purge scheduled every ${purge_interval}s"
else
  echo "[cardiobridge] in-process retention purge disabled (PURGE_INTERVAL_SECONDS=0)"
fi

echo "[cardiobridge] starting web server on port ${PORT:-3000}..."
# The entrypoint owns the purge loop in Docker; do not start the in-process
# Next.js scheduler as well.
export PURGE_SCHEDULER=entrypoint
exec node server.js
