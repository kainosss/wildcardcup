#!/usr/bin/env bash
# Starts the Worker locally against a brand-new, throwaway D1 database for browser tests.
# Never touches Cloudflare: --local state lives under .wrangler/e2e (git-ignored).
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_HIDE_BANNER=true
export WRANGLER_SEND_METRICS=false
export WRANGLER_UPDATE_CHECK=false
PORT="${E2E_PORT:-8788}"
STATE=".wrangler/e2e"
rm -rf "$STATE"
[ -f .dev.vars ] || cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply DB --local --persist-to "$STATE" >/dev/null
exec npx wrangler dev --port "$PORT" --ip 127.0.0.1 --persist-to "$STATE" --log-level warn
