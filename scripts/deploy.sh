#!/usr/bin/env bash
# Deploys The Wildcard Cup to the organiser's own Cloudflare account.
#
#   First run : creates ONE new D1 database (wildcardcup-tournament) and a private
#               config file (wrangler.production.jsonc, git-ignored) with a hard-to-guess
#               Worker name. Nothing existing in the account is read, changed or removed.
#   Every run : checks + tests, applies database migrations, builds, deploys.
#
# Needs: Node 22+, and `npx wrangler login` done once on this computer.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false

CONF="wrangler.production.jsonc"
DB_NAME="wildcardcup-tournament"

npx wrangler whoami >/dev/null 2>&1 || { echo "Not logged in. Run: npx wrangler login"; exit 1; }

if [ ! -f "$CONF" ]; then
  SUFFIX=$(LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c 12 || true)
  WORKER="wildcardcup-${SUFFIX}"
  echo "Creating the D1 database '$DB_NAME' (one time)…"
  OUT=$(npx wrangler d1 create "$DB_NAME" --no-update-config </dev/null 2>&1) || { echo "$OUT"; echo "Stopped: the database could not be created. Nothing was deployed."; exit 1; }
  DB_ID=$(printf '%s' "$OUT" | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1)
  [ -n "$DB_ID" ] || { echo "$OUT"; echo "Stopped: could not read the new database id."; exit 1; }
  cat > "$CONF" <<JSON
{
  // Production config for The Wildcard Cup. Private: holds the Worker name and database id.
  // Keep a copy somewhere safe; it is git-ignored on purpose.
  "\$schema": "node_modules/wrangler/config-schema.json",
  "name": "${WORKER}",
  "main": "src/server/index.ts",
  "compatibility_date": "2026-12-01",
  "send_metrics": false,
  "workers_dev": true,
  "preview_urls": false,
  "assets": {
    "directory": "dist/client",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*"]
  },
  "d1_databases": [
    { "binding": "DB", "database_name": "${DB_NAME}", "database_id": "${DB_ID}", "migrations_dir": "migrations" }
  ]
}
JSON
  echo "Created $CONF (Worker: $WORKER, database: $DB_NAME)."
fi

if [ "${SKIP_CHECKS:-}" != "1" ]; then
  npm run check
fi
npx wrangler d1 migrations apply DB --remote -c "$CONF"
npm run build
npx wrangler deploy -c "$CONF"
echo
echo "Done. Open the workers.dev address printed above on your phone."
