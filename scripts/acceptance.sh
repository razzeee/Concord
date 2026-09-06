#!/usr/bin/env bash
set -euo pipefail

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-concord-acceptance}"
export RUNNER_TOKEN="${RUNNER_TOKEN:-acceptance-runner-token-long-enough}"
export REPOSITORY_ENCRYPTION_KEY="${REPOSITORY_ENCRYPTION_KEY:-MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=}"
export BOOTSTRAP_EMAIL="${BOOTSTRAP_EMAIL:-admin@example.com}"
export BOOTSTRAP_PASSWORD="${BOOTSTRAP_PASSWORD:-acceptance-password}"
export MEMBER_EMAIL="${MEMBER_EMAIL:-member@example.com}"
export RUNNER_ALLOW_LOCAL_REPOSITORIES=true
export POSTGRES_PORT="${POSTGRES_PORT:-5432}"
export WEB_PORT="${WEB_PORT:-4180}"
export TEST_DATABASE_URL="postgres://concord:concord@localhost:${POSTGRES_PORT}/concord"
export WEB_ORIGIN="${WEB_ORIGIN:-http://localhost:${WEB_PORT}}"
export PLAYWRIGHT_BASE_URL="${PLAYWRIGHT_BASE_URL:-$WEB_ORIGIN}"
export FORGEJO_PORT="${FORGEJO_PORT:-3000}"

cleanup() {
  status=$?
  if [[ "$status" -ne 0 && "${KEEP_ACCEPTANCE_ON_FAILURE:-false}" == "true" ]]; then
    return
  fi
  docker compose down --volumes --remove-orphans
}
trap cleanup EXIT

docker compose down --volumes --remove-orphans
docker compose up --wait forgejo
source scripts/forgejo-acceptance-bootstrap.sh
export PROVISIONING_FORGEJO_URL="$FORGEJO_INTERNAL_URL"
export PROVISIONING_FORGEJO_TOKEN="$FORGEJO_TEST_TOKEN"
docker compose up --build --wait
running_services="$(docker compose ps --status running --services)"
for service in postgres minio forgejo api worker runner web; do
  case $'\n'"$running_services"$'\n' in
    *$'\n'"$service"$'\n'*) ;;
    *) printf 'Expected Compose service %s to be running\n' "$service" >&2; exit 1 ;;
  esac
done

docker compose exec -T api node --input-type=module -e '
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

docker compose exec -T runner cp -R /app/tests/fixtures/context-repository /tmp/concord-context-fixture
docker compose exec -T runner git init --initial-branch=main /tmp/concord-context-fixture
docker compose exec -T runner git -C /tmp/concord-context-fixture config user.email fixture@example.com
docker compose exec -T runner git -C /tmp/concord-context-fixture config user.name "Acceptance Fixture"
docker compose exec -T runner git -C /tmp/concord-context-fixture add .
docker compose exec -T runner git -C /tmp/concord-context-fixture commit -m "Add canonical context fixture"

docker compose exec -T runner cp -R /app/tests/fixtures/application-repository /tmp/concord-application-fixture
docker compose exec -T runner git init --initial-branch=main /tmp/concord-application-fixture
docker compose exec -T runner git -C /tmp/concord-application-fixture config user.email fixture@example.com
docker compose exec -T runner git -C /tmp/concord-application-fixture config user.name "Acceptance Fixture"
docker compose exec -T runner git -C /tmp/concord-application-fixture add .
docker compose exec -T runner git -C /tmp/concord-application-fixture commit -m "Add application fixture"

for attempt in 1 2; do
  docker compose run --rm \
    -e BOOTSTRAP_EMAIL="$BOOTSTRAP_EMAIL" \
    -e BOOTSTRAP_PASSWORD="$BOOTSTRAP_PASSWORD" \
    api node packages/auth/dist/bootstrap.js
done

test "$(docker compose exec -T postgres psql -U concord -d concord -tAc "select count(*) from users where lower(email) = lower('$BOOTSTRAP_EMAIL')")" -eq 1
docker compose run --rm \
  -e BOOTSTRAP_EMAIL="$MEMBER_EMAIL" \
  -e BOOTSTRAP_PASSWORD="$BOOTSTRAP_PASSWORD" \
  api node packages/auth/dist/bootstrap.js
pnpm test:e2e

docker compose stop worker api web runner
pnpm test:integration
pnpm --filter @concord/git test:forgejo
