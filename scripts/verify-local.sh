#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
revision=$(git rev-parse HEAD)
if [[ -n $(git status --porcelain) ]]; then
  revision+=" with local changes"
fi
printf 'Verifying %s\n' "$revision"

scratch=$(mktemp -d "$PWD/../concord-verify.XXXXXXXX")
container=
cleanup() {
  local result=$?
  if [[ -n "$container" ]]; then
    podman rm --force --volumes --ignore "$container" >/dev/null || result=1
  fi
  find "$scratch" -type d -exec chmod u+rwx {} + || result=1
  rm -rf -- "$scratch" || result=1
  if ((result)); then
    printf 'Verification failed for %s\n' "$revision" >&2
  else
    printf 'Verification passed for %s\n' "$revision"
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export TMPDIR="$scratch"
unset DATABASE_URL TEST_DATABASE_URL

available=$(df -Pk "$scratch" | awk 'END {print $4}')
if ((available < 1024 * 1024)); then
  echo "Local verification needs at least 1 GiB free beside the checkout." >&2
  exit 1
fi
printf 'write probe\n' > "$scratch/probe"
command -v podman >/dev/null || { echo "Install Podman for disposable PostgreSQL." >&2; exit 1; }

pnpm format:check
pnpm lint
pnpm lint:ui
pnpm build
pnpm check
pnpm test

password=$(node -p 'crypto.randomUUID()')
container=$(podman run --detach \
  --publish 127.0.0.1::5432 \
  --env POSTGRES_USER=concord --env POSTGRES_DB=concord_test \
  --env "POSTGRES_PASSWORD=$password" \
  --health-cmd 'pg_isready -h 127.0.0.1 -U concord -d concord_test' \
  --health-interval 1s --health-retries 30 postgres:17-alpine)
timeout 60 podman wait --condition healthy "$container" >/dev/null
address=$(podman port "$container" 5432/tcp)
[[ $address =~ ^127\.0\.0\.1:[0-9]+$ ]]
export DATABASE_URL="postgres://concord:$password@$address/concord_test"
pnpm db:migrate
TEST_DATABASE_URL="$DATABASE_URL" pnpm test:integration
