#!/bin/bash
# The daily agent run, as launchd starts it at 08:00 (docs/ROADMAP.md D24).
#
# This file is COPIED to ~/.local/bin/simple-crm-agent at install, and launchd runs the copy.
# macOS privacy protection (TCC) denies anything launchd starts any access to ~/Documents,
# where the repo and its database live, so a script there fails with "Operation not
# permitted". This wrapper touches nothing in ~/Documents: it asks the running dev server to
# do the run (POST /api/agent/run), and the server, started from a terminal or the desktop
# app, has that access.
#
# If the dev server isn't running, nothing happens and the log says so. Run `npm run agent`
# by hand later, or press Plan now at /actions.
#
# Usage: simple-crm-agent [--dry-run]
set -uo pipefail

APP="${CRM_APP_URL:-http://localhost:3000}"
QUERY=""
[ "${1:-}" = "--dry-run" ] && QUERY="?dryRun=1"
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

log "agent run${QUERY:+ (dry run)}"
body="$(/usr/bin/curl -sS -X POST --max-time 300 -w '\n%{http_code}' "$APP/api/agent/run$QUERY" 2>&1)"
status=$?
if [ $status -ne 0 ]; then
  log "dev server not reachable at $APP (curl exit $status), so nothing ran today."
  log "Start it with 'npm run dev', then press Plan now at $APP/actions or run 'npm run agent'."
  exit 0
fi

code="${body##*$'\n'}"
json="${body%$'\n'*}"
if [ "$code" != "200" ]; then
  log "agent run failed: HTTP $code $json"
  exit 1
fi

# Print the run's own log lines, one per line.
printf '%s' "$json" | /usr/bin/python3 -c 'import json,sys; [print("  "+l) for l in json.load(sys.stdin).get("log",[])]'
