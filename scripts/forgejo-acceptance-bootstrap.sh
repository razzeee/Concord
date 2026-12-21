#!/usr/bin/env bash

# This file is sourced by acceptance.sh so its exports reach the test process.
FORGEJO_ADMIN_USERNAME="${FORGEJO_ADMIN_USERNAME:-werkli-admin}"
FORGEJO_ADMIN_PASSWORD="${FORGEJO_ADMIN_PASSWORD:-acceptance-admin-password}"
FORGEJO_TEST_USERNAME="${FORGEJO_TEST_USERNAME:-werkli-provider}"
FORGEJO_TEST_PASSWORD="${FORGEJO_TEST_PASSWORD:-acceptance-provider-password}"
FORGEJO_CONTEXT_REPOSITORY_NAME="${FORGEJO_CONTEXT_REPOSITORY_NAME:-context-repository}"
FORGEJO_APPLICATION_REPOSITORY_NAME="${FORGEJO_APPLICATION_REPOSITORY_NAME:-application-repository}"
FORGEJO_OTHER_PRIVATE_REPOSITORY_NAME="${FORGEJO_OTHER_PRIVATE_REPOSITORY_NAME:-admin-private-repository}"

export FORGEJO_INTERNAL_URL="${FORGEJO_INTERNAL_URL:-http://forgejo:3000}"
export FORGEJO_HOST_URL="${FORGEJO_HOST_URL:-http://127.0.0.1:${FORGEJO_PORT:-3000}}"
export FORGEJO_TEST_URL="$FORGEJO_HOST_URL"
export FORGEJO_TEST_USERNAME

docker compose exec -T -u git forgejo forgejo admin user create \
  --username "$FORGEJO_ADMIN_USERNAME" \
  --password "$FORGEJO_ADMIN_PASSWORD" \
  --email forgejo-admin@example.com \
  --admin \
  --must-change-password=false
docker compose exec -T -u git forgejo forgejo admin user create \
  --username "$FORGEJO_TEST_USERNAME" \
  --password "$FORGEJO_TEST_PASSWORD" \
  --email forgejo-provider@example.com \
  --must-change-password=false

forgejo_api() {
  local username="$1"
  local password="$2"
  local method="$3"
  local path="$4"
  local body="${5:-}"
  local arguments=(--fail --silent --show-error --user "$username:$password" --request "$method")
  if [[ -n "$body" ]]; then
    arguments+=(--header 'content-type: application/json' --data "$body")
  fi
  curl "${arguments[@]}" "$FORGEJO_HOST_URL/api/v1$path"
}

FORGEJO_TEST_TOKEN="$(forgejo_api "$FORGEJO_TEST_USERNAME" "$FORGEJO_TEST_PASSWORD" POST "/users/$FORGEJO_TEST_USERNAME/tokens" '{"name":"werkli-acceptance","scopes":["all"]}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).sha1')"
export FORGEJO_TEST_TOKEN

FORGEJO_REVOKED_TEST_TOKEN="$(forgejo_api "$FORGEJO_TEST_USERNAME" "$FORGEJO_TEST_PASSWORD" POST "/users/$FORGEJO_TEST_USERNAME/tokens" '{"name":"werkli-revoked","scopes":["all"]}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).sha1')"
forgejo_api "$FORGEJO_TEST_USERNAME" "$FORGEJO_TEST_PASSWORD" DELETE "/users/$FORGEJO_TEST_USERNAME/tokens/werkli-revoked" >/dev/null
export FORGEJO_REVOKED_TEST_TOKEN

create_repository() {
  local username="$1"
  local password="$2"
  local name="$3"
  forgejo_api "$username" "$password" POST /user/repos "{\"name\":\"$name\",\"private\":true,\"default_branch\":\"main\"}"
}

context_repository="$(create_repository "$FORGEJO_TEST_USERNAME" "$FORGEJO_TEST_PASSWORD" "$FORGEJO_CONTEXT_REPOSITORY_NAME")"
application_repository="$(create_repository "$FORGEJO_TEST_USERNAME" "$FORGEJO_TEST_PASSWORD" "$FORGEJO_APPLICATION_REPOSITORY_NAME")"
other_private_repository="$(create_repository "$FORGEJO_ADMIN_USERNAME" "$FORGEJO_ADMIN_PASSWORD" "$FORGEJO_OTHER_PRIVATE_REPOSITORY_NAME")"

export FORGEJO_CONTEXT_REPOSITORY_ID="$(node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).id' <<<"$context_repository")"
export FORGEJO_CONTEXT_REPOSITORY_NAME
export FORGEJO_CONTEXT_REPOSITORY_FULL_NAME="$FORGEJO_TEST_USERNAME/$FORGEJO_CONTEXT_REPOSITORY_NAME"
export FORGEJO_REVIEW_REPOSITORY_PREFIX="$FORGEJO_TEST_USERNAME/review-repository"
repositories=("$FORGEJO_CONTEXT_REPOSITORY_FULL_NAME")
for project in desktop narrow; do
  forgejo_api "$FORGEJO_TEST_USERNAME" "$FORGEJO_TEST_PASSWORD" POST /user/repos \
    "{\"name\":\"review-repository-$project\",\"private\":false,\"default_branch\":\"main\"}" >/dev/null
  repositories+=("$FORGEJO_REVIEW_REPOSITORY_PREFIX-$project")
done
docker compose exec -T -u git forgejo forgejo admin user create \
  --username werkli-author --password "$FORGEJO_TEST_PASSWORD" \
  --email forgejo-author@example.com --must-change-password=false
for repository in "${repositories[@]}"; do
  forgejo_api "$FORGEJO_TEST_USERNAME" "$FORGEJO_TEST_PASSWORD" PUT \
    "/repos/$repository/collaborators/werkli-author" '{"permission":"write"}' >/dev/null
done
FORGEJO_PERSONAL_TOKEN="$(forgejo_api werkli-author "$FORGEJO_TEST_PASSWORD" POST /users/werkli-author/tokens '{"name":"werkli-author","scopes":["all"]}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).sha1')"
export FORGEJO_PERSONAL_TOKEN
export FORGEJO_APPLICATION_REPOSITORY_ID="$(node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).id' <<<"$application_repository")"
export FORGEJO_APPLICATION_REPOSITORY_NAME
export FORGEJO_APPLICATION_REPOSITORY_FULL_NAME="$FORGEJO_TEST_USERNAME/$FORGEJO_APPLICATION_REPOSITORY_NAME"
export FORGEJO_OTHER_PRIVATE_REPOSITORY_ID="$(node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).id' <<<"$other_private_repository")"
export FORGEJO_OTHER_PRIVATE_REPOSITORY_NAME
export FORGEJO_OTHER_PRIVATE_REPOSITORY_FULL_NAME="$FORGEJO_ADMIN_USERNAME/$FORGEJO_OTHER_PRIVATE_REPOSITORY_NAME"

fixture_directory="$(mktemp -d)"
cp -R tests/fixtures/context-repository/. "$fixture_directory"
git init --quiet --initial-branch=main "$fixture_directory"
git -C "$fixture_directory" config user.email fixture@example.com
git -C "$fixture_directory" config user.name "Acceptance Fixture"
git -C "$fixture_directory" add .
git -C "$fixture_directory" commit --quiet -m "Add canonical context fixture"
for repository in "${repositories[@]}"; do
  GIT_AUTH_HEADER="Authorization: Basic $(printf '%s:%s' "$FORGEJO_TEST_USERNAME" "$FORGEJO_TEST_TOKEN" | openssl base64 -A)" \
    git -C "$fixture_directory" --config-env=http.extraHeader=GIT_AUTH_HEADER push --quiet "$FORGEJO_HOST_URL/$repository.git" main
done
rm -rf "$fixture_directory"
