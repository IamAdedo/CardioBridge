#!/bin/sh
set -eu

echo "[cardiobridge] applying database migrations..."
node /app/scripts/db-setup.mjs

if [ "${SEED_DEMO_CLINICIAN:-false}" = "true" ]; then
  echo "[cardiobridge] seeding demo clinician..."
  node /app/scripts/seed.mjs
fi

echo "[cardiobridge] starting web server on port ${PORT:-3000}..."
exec node server.js
