#!/usr/bin/env bash
set -euo pipefail

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-concord-acceptance}"
export RUNNER_TOKEN="${RUNNER_TOKEN:-acceptance-runner-token-long-enough}"
export REPOSITORY_ENCRYPTION_KEY="${REPOSITORY_ENCRYPTION_KEY:-MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=}"
export BOOTSTRAP_EMAIL="${BOOTSTRAP_EMAIL:-admin@example.com}"
export BOOTSTRAP_PASSWORD="${BOOTSTRAP_PASSWORD:-acceptance-password}"
export MEMBER_EMAIL="${MEMBER_EMAIL:-member@example.com}"
export RUNNER_ALLOW_LOCAL_REPOSITORIES=true
export TEST_DATABASE_URL="postgres://concord:concord@localhost:5432/concord"

cleanup() {
  docker compose down --volumes --remove-orphans
}
trap cleanup EXIT

docker compose down --volumes --remove-orphans
docker compose up --build --wait
test "$(docker compose ps --status running --services | wc -l)" -eq 6

docker compose exec -T runner cp -R /app/tests/fixtures/context-repository /tmp/concord-context-fixture
docker compose exec -T runner git init --initial-branch=main /tmp/concord-context-fixture
docker compose exec -T runner git -C /tmp/concord-context-fixture config user.email fixture@example.com
docker compose exec -T runner git -C /tmp/concord-context-fixture config user.name "Acceptance Fixture"
docker compose exec -T runner git -C /tmp/concord-context-fixture add .
docker compose exec -T runner git -C /tmp/concord-context-fixture commit -m "Add canonical context fixture"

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
