#!/usr/bin/env bash
set -euo pipefail
ROOT="$(dirname "$(dirname "$(realpath "$0")")")"
COMPOSE=(docker compose --project-name werkli-penpot-acceptance --file "$ROOT/compose.penpot-test.yaml")
if [[ "${1:-}" == "down" ]]; then
  "${COMPOSE[@]}" down --volumes --remove-orphans
  exit
fi
if [[ "${1:-}" != "" ]]; then
  printf 'Usage: bash scripts/penpot-acceptance.sh [down]\n' >&2
  exit 2
fi
if [[ ! -f "$ROOT/apps/api/dist/app.js" || ! -f "$ROOT/apps/worker/dist/penpot.js" || ! -f "$ROOT/node_modules/vitest/vitest.mjs" ]]; then
  printf 'Run pnpm install --frozen-lockfile and pnpm build before acceptance.\n' >&2
  exit 2
fi
cleanup() {
  if [[ "${PENPOT_ACCEPTANCE_KEEP:-0}" != 1 ]]; then
    "${COMPOSE[@]}" down --volumes --remove-orphans
  fi
}
trap cleanup EXIT
# Reset only this reserved project. Never use the normal compose file or host DB.
"${COMPOSE[@]}" down --volumes --remove-orphans
"${COMPOSE[@]}" create
docker cp "$ROOT/apps/web/nginx.conf" "$("${COMPOSE[@]}" ps -aq callback):/tmp/default.conf.template"
"${COMPOSE[@]}" up --detach
# Streaming also works when the Docker daemon cannot see the CLI's filesystem.
tar -C "$ROOT" --exclude=.git --exclude=.scratch --exclude=.env --exclude='.env.*' --exclude=test-results --exclude=playwright-report -cf - . | "${COMPOSE[@]}" exec -T receiver tar -xf - -C /workspace
"${COMPOSE[@]}" exec -T receiver node scripts/penpot-acceptance.mjs
