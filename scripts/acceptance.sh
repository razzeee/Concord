#!/usr/bin/env bash
set -euo pipefail

# Fail before registering destructive application-volume cleanup. This check is
# read-only; it neither provisions a host nor substitutes the rootful daemon.
node scripts/check-command-runtime-config.mjs
export COMPOSE_FILE=compose.yaml:compose.runner-rootless.yaml:compose.command-acceptance.yaml
export ACCEPTANCE_PROXY_TOKEN="${ACCEPTANCE_PROXY_TOKEN:-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')}"
export COMMAND_PROXY_URL="http://127.0.0.1:${COMMAND_PROXY_PORT:-4103}"

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-concord-acceptance}"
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

docker compose exec -T runner node --input-type=module -e '
  import { createRequire } from "node:module";
  const require = createRequire(new URL("./packages/commands/package.json", import.meta.url));
  const { S3Client, CreateBucketCommand, HeadBucketCommand } = require("@aws-sdk/client-s3");
  const client = new S3Client({endpoint:process.env.S3_ENDPOINT,region:process.env.S3_REGION,forcePathStyle:true,credentials:{accessKeyId:process.env.S3_ACCESS_KEY_ID,secretAccessKey:process.env.S3_SECRET_ACCESS_KEY}});
  const Bucket=process.env.S3_COMMAND_BUCKET;
  try { await client.send(new HeadBucketCommand({Bucket})); }
  catch(error) { if(error.$metadata?.httpStatusCode!==404) throw error; await client.send(new CreateBucketCommand({Bucket})); }
  finally { client.destroy(); }
'
docker compose exec -T -e RUNNER_ISOLATION_POOL_ID="$RUNNER_ISOLATION_POOL_ID" runner node node_modules/vitest/vitest.mjs run tests/isolation/command-runtime.test.ts --maxWorkers=1 --no-file-parallelism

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
pnpm exec playwright test --config playwright.command-runtime.config.ts --retries=0
pnpm test:e2e

docker compose stop worker api web runner
pnpm test:integration
pnpm --filter @concord/git test:forgejo
