#!/usr/bin/env bash
set -euo pipefail
umask 077
engine=${CONTAINER_ENGINE:-docker}
previous=${1:?Supply the previous release commit}
candidate=${2:?Supply the candidate commit}
[[ $previous =~ ^[0-9a-f]{40}$ && $candidate =~ ^[0-9a-f]{40}$ && $previous != "$candidate" ]]
git merge-base --is-ancestor "$previous" "$candidate"
brand() {
  if git grep -q WERKLI_IMAGE_TAG "$1" -- compose.yaml; then echo werkli; else echo concord; fi
}
for revision in "$previous" "$candidate"; do
  release_brand=$(brand "$revision")
  for service in api worker runner web; do
    image="ghcr.io/razzeee/$release_brand-$service:$revision"
    actual=$("$engine" image inspect --format '{{index .Config.Labels "org.opencontainers.image.source"}}:{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
    [[ $actual == "https://github.com/razzeee/Werkli:$revision" || ( $release_brand == concord && $actual == "https://github.com/razzeee/Concord:$revision" ) ]]
    echo "$image $("$engine" image inspect --format '{{.Id}} {{.RepoDigests}}' "$image")"
  done
done

storage=werkli
if git grep -q /var/lib/concord-runner "$previous" -- compose.yaml; then storage=concord; fi
dir=$(mktemp -d)
project=install-$(openssl rand -hex 12)
compose() {
  env -i PATH="$PATH" HOME="$HOME" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-}" \
    PODMAN_COMPOSE_WARNING_LOGS=false "${release_brand^^}_IMAGE_TAG=$revision" "$engine" compose -p "$project" \
    --env-file "$dir/settings" -f "$dir/compose.yaml" "${image_files[@]}" \
    -f "$dir/private.yaml" -f "$dir/worker.yaml" "$@"
}
cleanup() {
  compose down -v
  rm -rf -- "$dir"
}
cat >"$dir/template.yaml" <<'YAML'
networks:
  default:
    internal: true
services:
  postgres:
    ports: !reset []
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U werkli -d werkli"]
  forgejo:
    ports: !reset []
  api:
    ports: !reset []
    environment:
      WERKLI_SMTP_URL: smtp://127.0.0.1:2525
      WERKLI_SMTP_FROM: werkli@example.test
  web:
    ports: !reset []
    tmpfs:
      - /run:mode=1777
  model:
    image: ghcr.io/razzeee/${MODEL_PREFIX}-api:${MODEL_TAG}
    command: ["node", "--input-type=module", "-e", "await import('data:text/javascript;base64,${MODEL_SCRIPT}')"]
YAML
cat >"$dir/settings" <<EOF
WERKLI_STORAGE_PREFIX=$storage
MODEL_TAG=$previous
MODEL_PREFIX=$(brand "$previous")
$(brand "$previous" | tr '[:lower:]' '[:upper:]')_DB_PASSWORD=$(openssl rand -hex 32)
MODEL_SCRIPT=$(openssl base64 -A -in scripts/install-model.mjs)
RUNNER_TOKEN=$(openssl rand -hex 32)
RUNNER_SIGNING_KEY=$(openssl rand -base64 32)
RUNNER_VERIFICATION_TOKEN=$(openssl rand -hex 32)
REPOSITORY_ENCRYPTION_KEY=$(openssl rand -base64 32)
RUNNER_ALLOW_LOCAL_REPOSITORIES=true
EOF
release() {
  revision=$1
  release_brand=$(brand "$revision")
  sed -e "s/WERKLI_/${release_brand^^}_/g" -e "s/-U werkli -d werkli/-U $release_brand -d $release_brand/" "$dir/template.yaml" >"$dir/private.yaml"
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
  compose exec -T -e WERKLI_STORAGE_PREFIX="$storage" api node --input-type=module - "$@" <scripts/install-upgrade.mjs
}
start() {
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
  fixture park "$(compose exec -T runner git -C /var/lib/${storage}-runner/context rev-parse HEAD)"
}
resume() {
  up postgres runner api web
  fixture compare
  up worker
  fixture answer
  compose exec -T runner git -C /var/lib/${storage}-runner/context show HEAD:context/product/features/refunds.md | grep -Fx 'Refund policy.'
  compose stop worker web api runner
  up runner api web worker
  fixture reopen "$(compose exec -T runner git -C /var/lib/${storage}-runner/context rev-parse HEAD)"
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
if [[ $release_brand == concord && $(brand "$candidate") == werkli ]]; then
  compose exec -T postgres psql -X -U concord -d postgres <scripts/rename-concord.sql
  if ! grep -q CONCORD_DB_PASSWORD "$dir/compose.yaml"; then
    sed -i 's/^CONCORD_DB_PASSWORD=.*/CONCORD_DB_PASSWORD=concord/' "$dir/settings"
  fi
  compose stop postgres
  sed -i 's/^CONCORD_/WERKLI_/' "$dir/settings"
fi
release "$candidate"
resume
compose down -v
project=install-$(openssl rand -hex 12)
storage=werkli
sed -i '/^WERKLI_STORAGE_PREFIX=/d' "$dir/settings"
sed -i "s/^WERKLI_DB_PASSWORD=.*/WERKLI_DB_PASSWORD=$(openssl rand -hex 32)/" "$dir/settings"
start
resume
