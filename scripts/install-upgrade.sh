#!/usr/bin/env bash
set -euo pipefail
umask 077
engine=${CONTAINER_ENGINE:-docker}
previous=${1:?Supply the previous release commit}
candidate=${2:?Supply the candidate commit}
[[ $previous =~ ^[0-9a-f]{40}$ && $candidate =~ ^[0-9a-f]{40}$ && $previous != "$candidate" ]]
git merge-base --is-ancestor "$previous" "$candidate"
for revision in "$previous" "$candidate"; do
  for service in api worker runner web; do
    image="ghcr.io/razzeee/concord-$service:$revision"
    actual=$("$engine" image inspect --format '{{index .Config.Labels "org.opencontainers.image.source"}}:{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
    test "$actual" = "https://github.com/razzeee/Concord:$revision"
    echo "$image $("$engine" image inspect --format '{{.Id}} {{.RepoDigests}}' "$image")"
  done
done

dir=$(mktemp -d)
project=install-$(openssl rand -hex 12)
compose() {
  env -i PATH="$PATH" HOME="$HOME" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-}" \
    PODMAN_COMPOSE_WARNING_LOGS=false CONCORD_IMAGE_TAG="$revision" "$engine" compose -p "$project" \
    --env-file "$dir/settings" -f "$dir/compose.yaml" "${image_files[@]}" \
    -f "$dir/private.yaml" -f "$dir/worker.yaml" "$@"
}
cleanup() {
  compose down -v
  rm -rf -- "$dir"
}
cat >"$dir/private.yaml" <<'YAML'
networks:
  default:
    internal: true
services:
  postgres:
    ports: !reset []
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U concord -d concord"]
  forgejo:
    ports: !reset []
  api:
    ports: !reset []
    environment:
      CONCORD_SMTP_URL: smtp://127.0.0.1:2525
      CONCORD_SMTP_FROM: concord@example.test
  web:
    ports: !reset []
    tmpfs:
      - /run:mode=1777
  model:
    image: ghcr.io/razzeee/concord-api:${MODEL_TAG}
    command: ["node", "--input-type=module", "-e", "await import('data:text/javascript;base64,${MODEL_SCRIPT}')"]
YAML
cat >"$dir/settings" <<EOF
MODEL_TAG=$previous
MODEL_SCRIPT=$(openssl base64 -A -in scripts/install-model.mjs)
RUNNER_TOKEN=$(openssl rand -hex 32)
RUNNER_SIGNING_KEY=$(openssl rand -base64 32)
RUNNER_VERIFICATION_TOKEN=$(openssl rand -hex 32)
REPOSITORY_ENCRYPTION_KEY=$(openssl rand -base64 32)
RUNNER_ALLOW_LOCAL_REPOSITORIES=true
EOF
release() {
  revision=$1
  git show "$revision:compose.yaml" >"$dir/compose.yaml"
  image_files=()
  if git cat-file -e "$revision:compose.ghcr.yaml" 2>/dev/null; then
    git show "$revision:compose.ghcr.yaml" >"$dir/compose.ghcr.yaml"
    image_files=(-f "$dir/compose.ghcr.yaml")
  fi
  echo 'services: {}' >"$dir/worker.yaml"
  if git grep -q RUNNER_VERIFICATION_TOKEN "$revision" -- apps/worker/src/worker.ts; then
    cat >"$dir/worker.yaml" <<'YAML'
services:
  worker:
    environment:
      RUNNER_VERIFICATION_TOKEN: ${RUNNER_VERIFICATION_TOKEN}
YAML
  fi
}
up() {
  compose up --wait --no-build --pull never "$@" >/dev/null
}
fixture() {
  compose exec -T api node --input-type=module - "$@" <scripts/install-upgrade.mjs
}
start() {
  if grep -q CONCORD_DB_PASSWORD "$dir/compose.yaml"; then
    sed -i '/^CONCORD_DB_PASSWORD=/d' "$dir/settings"
    echo "CONCORD_DB_PASSWORD=$(openssl rand -hex 32)" >>"$dir/settings"
  fi
  up postgres runner api web model forgejo worker
  test "$("$engine" network inspect --format '{{.Internal}}' "${project}_default")" = true
  compose stop worker
  compose exec -T -u git forgejo forgejo admin user create --username fixture --email fixture@example.test --password private-fixture --must-change-password=false
  compose exec -T -e BOOTSTRAP_EMAIL=admin@example.test -e BOOTSTRAP_PASSWORD=private-fixture api node packages/auth/dist/bootstrap.js
  compose exec -T runner sh -eu <<'SH'
cd "$RUNNER_CHECKOUT_ROOT"
cp -R /app/tests/fixtures/context-repository context
cd context
git init -q -b main
git add .
git -c user.email=fixture@example.test -c user.name=Fixture commit -qm Initial
git config receive.denyCurrentBranch updateInstead
SH
  fixture park "$(compose exec -T runner git -C /var/lib/concord-runner/context rev-parse HEAD)"
}
resume() {
  up postgres runner api web
  fixture compare
  up worker
  fixture answer
  compose exec -T runner git -C /var/lib/concord-runner/context show HEAD:context/product/features/refunds.md | grep -Fx 'Refund policy.'
  compose stop worker web api runner
  up runner api web worker
  fixture reopen "$(compose exec -T runner git -C /var/lib/concord-runner/context rev-parse HEAD)"
  compose exec -T runner sh -eu <<'SH'
cd "$RUNNER_CHECKOUT_ROOT/context"
test "$(git rev-list --count HEAD)" = 3
story=$(git diff --name-only HEAD^ HEAD -- context/product/stories)
git show "HEAD:$story" | grep -F 'Show itemized refunds'
git show "HEAD:$story" | grep -Fx -- '- Show the refund date.'
SH
}
release "$previous"
trap cleanup EXIT
start
compose stop web api runner
release "$candidate"
resume
compose down -v
project=install-$(openssl rand -hex 12)
start
resume
