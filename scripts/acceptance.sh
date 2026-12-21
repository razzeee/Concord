#!/usr/bin/env bash
set -euo pipefail

override=
case ${1:-} in
  --published)
    WERKLI_IMAGE_TAG=$(git rev-parse HEAD)
    COMPOSE_PROJECT_NAME="werkli-browser-$(openssl rand -hex 12)"
    export WERKLI_IMAGE_TAG COMPOSE_PROJECT_NAME
    override=$(mktemp)
    export COMPOSE_FILE="compose.yaml:$override"
    cat > "$override" <<'YAML'
services:
  api:
    environment:
      WERKLI_ALLOW_DETERMINISTIC_ADAPTER: "true"
  worker:
    environment:
      WERKLI_ALLOW_DETERMINISTIC_ADAPTER: "true"
YAML
    ;;
  "")
    pnpm test:isolation
    export KVM_GID=$(stat -c %g /dev/kvm)
    export COMPOSE_FILE=compose.yaml:compose.build.yaml:compose.runner-kvm.yaml:compose.command-acceptance.yaml
    export ACCEPTANCE_PROXY_TOKEN="${ACCEPTANCE_PROXY_TOKEN:-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')}"
    export COMMAND_PROXY_URL="http://127.0.0.1:${COMMAND_PROXY_PORT:-4103}"
    ;;
  *) exit 2 ;;
esac

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-werkli-acceptance}"
export RUNNER_TOKEN="${RUNNER_TOKEN:-acceptance-runner-token-long-enough}"
export RUNNER_SIGNING_KEY="${RUNNER_SIGNING_KEY:-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64"))')}"
export RUNNER_VERIFICATION_TOKEN="${RUNNER_VERIFICATION_TOKEN:-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')}"
export RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS="${RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS:-http://forgejo:3000}"
export REPOSITORY_ENCRYPTION_KEY="${REPOSITORY_ENCRYPTION_KEY:-MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=}"
export BOOTSTRAP_EMAIL="${BOOTSTRAP_EMAIL:-admin@example.com}"
export BOOTSTRAP_PASSWORD="${BOOTSTRAP_PASSWORD:-acceptance-password}"
export MEMBER_EMAIL="${MEMBER_EMAIL:-member@example.com}"
export RUNNER_ALLOW_LOCAL_REPOSITORIES=true
export POSTGRES_PORT="${POSTGRES_PORT:-5432}"
export WEB_PORT="${WEB_PORT:-4180}"
export WERKLI_DB_PASSWORD="$(openssl rand -hex 32)"
export TEST_DATABASE_URL="postgres://werkli:${WERKLI_DB_PASSWORD}@127.0.0.1:${POSTGRES_PORT}/werkli"
export WEB_ORIGIN="${WEB_ORIGIN:-http://localhost:${WEB_PORT}}"
export PLAYWRIGHT_BASE_URL="${PLAYWRIGHT_BASE_URL:-$WEB_ORIGIN}"
export FORGEJO_PORT="${FORGEJO_PORT:-3000}"
tls=$(mktemp -d)

cleanup() {
  status=$?
  if [[ "$status" -ne 0 && "${KEEP_ACCEPTANCE_ON_FAILURE:-false}" == "true" ]]; then
    return
  fi
  docker compose down --volumes --remove-orphans
  rm -rf "$tls"
  if [[ -n $override ]]; then rm -f "$override"; fi
}
trap cleanup EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=forgejo \
  -addext 'subjectAltName=DNS:forgejo,IP:127.0.0.1' \
  -keyout "$tls/key.pem" -out "$tls/cert.pem" 2>/dev/null
chmod 644 "$tls/key.pem"
export FORGEJO_INTERNAL_URL=https://forgejo:3000
export FORGEJO_HOST_URL="https://127.0.0.1:$FORGEJO_PORT"
export NODE_EXTRA_CA_CERTS="$tls/cert.pem" GIT_SSL_CAINFO="$tls/cert.pem" CURL_CA_BUNDLE="$tls/cert.pem"
export COMPOSE_FILE="$COMPOSE_FILE:$tls/forgejo.yaml"
cat > "$tls/forgejo.yaml" <<YAML
services:
  forgejo:
    environment:
      FORGEJO__server__PROTOCOL: https
      FORGEJO__server__ROOT_URL: https://forgejo:3000/
      FORGEJO__server__CERT_FILE: /cert.pem
      FORGEJO__server__KEY_FILE: /key.pem
    volumes:
      - $tls/cert.pem:/cert.pem:ro
      - $tls/key.pem:/key.pem:ro
    healthcheck:
      test: ["CMD", "curl", "--cacert", "/cert.pem", "-f", "https://127.0.0.1:3000/api/healthz"]
  api:
    environment:
      PENPOT_BASE_URL: ""
      NODE_EXTRA_CA_CERTS: /cert.pem
    volumes: &trust
      - $tls/cert.pem:/cert.pem:ro
  worker:
    environment:
      NODE_EXTRA_CA_CERTS: /cert.pem
    volumes: *trust
  runner:
    environment:
      GIT_SSL_CAINFO: /cert.pem
      RUNNER_REPOSITORY_CA_FILE: /cert.pem
    volumes: *trust
YAML

if [[ ${1:-} == --published ]]; then
  docker compose pull api worker runner web
else
  docker compose down --volumes --remove-orphans
fi
docker compose up --wait forgejo postgres
source scripts/forgejo-acceptance-bootstrap.sh
export PROVISIONING_FORGEJO_URL="$FORGEJO_INTERNAL_URL"
export PROVISIONING_FORGEJO_TOKEN="$FORGEJO_TEST_TOKEN"
if [[ ${1:-} == --published ]]; then
  docker compose up --no-build --wait
else
  docker compose run --rm --build --no-deps api node packages/database/dist/migrate.js
  DATABASE_URL="postgres://werkli:${WERKLI_DB_PASSWORD}@postgres:5432/werkli" \
    docker compose run --rm --build --no-deps -e DATABASE_URL runner node scripts/command-journal.mjs fresh
  docker compose up --build --wait
fi
running_services="$(docker compose ps --status running --services)"
for service in postgres forgejo api worker runner web; do
  case $'\n'"$running_services"$'\n' in
    *$'\n'"$service"$'\n'*) ;;
    *) printf 'Expected Compose service %s to be running\n' "$service" >&2; exit 1 ;;
  esac
done

if [[ ${1:-} != --published ]]; then
  docker compose exec -T runner node --input-type=module -e '
    const response = await fetch("http://localhost:4102/capabilities", {headers: {authorization: `Bearer ${process.env.RUNNER_TOKEN}`}});
    if (!(await response.json()).execution) throw Error("Command guests unavailable");
  '
fi

docker compose exec -T api node --input-type=module -e '
  const reference = await fetch("http://web:8080/api/openapi.json");
  if (!reference.ok || (await reference.json()).openapi !== "3.1.0") throw new Error("OpenAPI document unavailable");
  for (const path of ["/api/docs", "/api/docs/static/swagger-ui-bundle.js"]) {
    const asset = await fetch(`http://web:8080${path}`);
    if (!asset.ok) throw new Error(`Missing API documentation asset: ${path}`);
  }
  for (const path of ["/api/webhooks/penpot", "/%61pi/webhooks/penpot"]) {
    const response = await fetch(`http://web:8080${path}/00000000-0000-0000-0000-000000000000/acceptance-callback-redaction-probe`, { method: "HEAD" });
    if (response.status !== 401) throw new Error("Expected unauthorized Penpot callback");
  }
'
callback_logs="$(docker compose logs --no-color web api)"
if [[ "$callback_logs" == *acceptance-callback-redaction-probe* ]]; then
  printf 'Penpot callback credential appeared in proxy or API logs\n' >&2
  exit 1
fi

docker compose exec -T runner cp -R /app/tests/fixtures/context-repository /tmp/werkli-context-fixture
docker compose exec -T runner git init --initial-branch=main /tmp/werkli-context-fixture
docker compose exec -T runner git -C /tmp/werkli-context-fixture config user.email fixture@example.com
docker compose exec -T runner git -C /tmp/werkli-context-fixture config user.name "Acceptance Fixture"
docker compose exec -T runner git -C /tmp/werkli-context-fixture add .
docker compose exec -T runner git -C /tmp/werkli-context-fixture commit -m "Add canonical context fixture"

docker compose exec -T runner cp -R /app/tests/fixtures/application-repository /tmp/werkli-application-fixture
docker compose exec -T runner git init --initial-branch=main /tmp/werkli-application-fixture
docker compose exec -T runner git -C /tmp/werkli-application-fixture config user.email fixture@example.com
docker compose exec -T runner git -C /tmp/werkli-application-fixture config user.name "Acceptance Fixture"
docker compose exec -T runner git -C /tmp/werkli-application-fixture add .
docker compose exec -T runner git -C /tmp/werkli-application-fixture commit -m "Add application fixture"

for attempt in 1 2; do
  docker compose run --rm \
    -e BOOTSTRAP_EMAIL="$BOOTSTRAP_EMAIL" \
    -e BOOTSTRAP_PASSWORD="$BOOTSTRAP_PASSWORD" \
    api node packages/auth/dist/bootstrap.js
done

test "$(docker compose exec -T postgres psql -U werkli -d werkli -tAc "select count(*) from users where lower(email) = lower('$BOOTSTRAP_EMAIL')")" -eq 1
docker compose run --rm \
  -e BOOTSTRAP_EMAIL="$MEMBER_EMAIL" \
  -e BOOTSTRAP_PASSWORD="$BOOTSTRAP_PASSWORD" \
  api node packages/auth/dist/bootstrap.js
if [[ ${1:-} == --published ]]; then
  forgejo_status=0
  pnpm --filter @werkli/git test:forgejo || forgejo_status=$?
  pnpm test:e2e
  exit "$forgejo_status"
fi
pnpm exec playwright test --config playwright.command-runtime.config.ts --retries=0
pnpm test:e2e

docker compose stop worker api web runner
pnpm test:integration
pnpm --filter @werkli/git test:forgejo
