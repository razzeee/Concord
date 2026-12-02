#!/usr/bin/env bash
set -euo pipefail

echo "== Concord Doctor =="

# 1. Check core HTTP endpoints
web_code=$(curl -sS -o /tmp/opencode/concord-doctor-web.html -w "%{http_code}" http://localhost:4180/ || echo "000")
favicon_code=$(curl -sS -o /dev/null -w "%{http_code}" http://localhost:4180/favicon.svg || echo "000")
api_ready_code=$(curl -sS -o /dev/null -w "%{http_code}" http://localhost:4100/health/ready || echo "000")
openapi_code=$(curl -sS -o /dev/null -w "%{http_code}" http://localhost:4100/api/openapi.json || echo "000")

echo "web (/):             HTTP ${web_code}"
echo "web (/favicon.svg):  HTTP ${favicon_code}"
echo "api (/health/ready): HTTP ${api_ready_code}"
echo "api (/openapi.json): HTTP ${openapi_code}"

if [[ "$web_code" != "200" ]] || [[ "$favicon_code" != "200" ]] || [[ "$api_ready_code" != "200" ]] || [[ "$openapi_code" != "200" ]]; then
  echo "FAIL: One or more Concord endpoints are not healthy." >&2
  docker compose ps >&2 || true
  exit 1
fi

if ! grep -q "<title>Concord</title>" /tmp/opencode/concord-doctor-web.html; then
  echo "FAIL: http://localhost:4180/ did not return the Concord SPA." >&2
  exit 1
fi

rm -f /tmp/opencode/concord-doctor-web.html
echo "OK: Concord stack is healthy and ready to verify."
