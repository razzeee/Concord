#!/usr/bin/env bash
# Exercise the cold recovery entry point against disposable volumes and PostgreSQL.
set -euo pipefail
umask 077
export CONTAINER_ENGINE=${CONTAINER_ENGINE:-docker}
engine=$CONTAINER_ENGINE
image=${RECOVERY_IMAGE:-postgres:17}
dir=$(mktemp -d)
src="concord_recovery_${RANDOM}_$$"
dst="${src}_restored"
orphan=
volumes=(postgres-data artifact-data forgejo-data runner-cache worktree-data agentsview-data agentsview-12345678-0000-4000-8000-000000000001 penpot-db penpot-assets)
export GNUPGHOME="$dir/keys"
mkdir -m 700 "$GNUPGHOME"
cleanup() {
  for project in "$src" "$dst"; do
    "$engine" rm -f "$project" "${project}_git" "${project}_penpot" "${project}_designdb" "${project}_redis" >/dev/null 2>&1 || true
    "$engine" network rm "$project" >/dev/null 2>&1 || true
  done
  for project in "$src" "$dst"; do
    for volume in "${volumes[@]}"; do "$engine" volume rm "${project}_$volume" >/dev/null 2>&1 || true; done
  done
  if [[ -n $orphan ]]; then "$engine" volume rm "$orphan" >/dev/null 2>&1 || true; fi
  gpgconf --kill gpg-agent
  rm -rf -- "$dir"
}
trap cleanup EXIT
base="$dir/previous"
previous=e21bc3c9d884d62094ea5ecdc76de91d0e1dca9e
echo "Recovery drill: $previous to $(git rev-parse HEAD)"
mkdir -p "$base/scripts"
git archive "$previous" -- apps/api apps/worker apps/runner packages tsconfig.json package.json pnpm-workspace.yaml | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
for package in apps/api apps/worker apps/runner packages/*; do
  if [[ -d $package/node_modules ]]; then cp -a "$package/node_modules" "$base/$package/"; fi
  modules="$base/$package/node_modules"
  if [[ -d $modules/@werkli && ! -e $modules/@concord ]]; then
    ln -s @werkli "$modules/@concord"
  fi
done
pnpm --dir "$base" --filter @concord/api... --filter @concord/worker... --filter @concord/runner... build
cp scripts/reference-recovery-{artifacts,workbench}-test.mjs "$base/scripts/"
gpg --batch --passphrase '' --quick-gen-key 'Werkli restore fixture' default default 1d
fingerprint=$(gpg --with-colons --list-secret-keys | awk -F: '$1=="fpr" && !found {print $10; found=1}')
gpg --export "$fingerprint" > "$dir/signers.gpg"
echo "REPOSITORY_ENCRYPTION_KEY=$(openssl rand -base64 32)" > "$dir/source.env"
for volume in "${volumes[@]}"; do "$engine" volume create "${src}_$volume" >/dev/null; done
start_db() {
  "$engine" run -d --name "$1" -e POSTGRES_PASSWORD=fixture -p 127.0.0.1::5432 \
    -v "${1}_postgres-data:/var/lib/postgresql/data" -v "${1}_artifact-data:/artifacts" \
    -v "${1}_worktree-data:/worktrees" "$image" >/dev/null
  for _ in {1..60}; do
    if "$engine" exec "$1" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then return; fi
    sleep 1
  done
  return 1
}
start_db "$src"
start_penpot() {
  local project=$1
  "$engine" network create "$project" >/dev/null
  "$engine" run -d --name "${project}_designdb" --network "$project" --network-alias database \
    -e POSTGRES_DB=penpot -e POSTGRES_USER=penpot -e POSTGRES_PASSWORD=fixture \
    -v "${project}_penpot-db:/var/lib/postgresql/data" docker.io/library/postgres:15-alpine >/dev/null
  "$engine" run -d --name "${project}_redis" --network "$project" --network-alias redis docker.io/library/redis:7-alpine >/dev/null
  for _ in {1..60}; do
    if "$engine" exec "${project}_designdb" pg_isready -h 127.0.0.1 -U penpot >/dev/null 2>&1; then break; fi
    sleep 1
  done
  "$engine" run -d --name "${project}_penpot" --network "$project" -p 127.0.0.1::6060 \
    -e PENPOT_PUBLIC_URI=http://localhost:6060 -e PENPOT_SECRET_KEY=disposable-werkli-recovery-fixture \
    -e 'PENPOT_FLAGS=enable-registration enable-login-with-password enable-access-tokens disable-admin-console disable-email-verification disable-secure-session-cookies disable-telemetry' \
    -e PENPOT_DATABASE_URI=postgresql://database/penpot -e PENPOT_DATABASE_USERNAME=penpot -e PENPOT_DATABASE_PASSWORD=fixture \
    -e PENPOT_REDIS_URI=redis://redis/0 -e PENPOT_OBJECTS_STORAGE_BACKEND=fs -e PENPOT_OBJECTS_STORAGE_FS_DIRECTORY=/opt/data/assets \
    -v "${project}_penpot-assets:/opt/data/assets" docker.io/penpotapp/backend:2.19.5 >/dev/null
  export PENPOT_ENDPOINT="http://$("$engine" port "${project}_penpot" 6060/tcp)"
  for _ in {1..120}; do
    if curl -fsS --max-time 2 "$PENPOT_ENDPOINT/api/main/methods/get-profile" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  "$engine" logs --tail 30 "${project}_penpot" >&2
  return 1
}
start_penpot "$src"
node --env-file="$dir/source.env" scripts/reference-recovery-design-test.mjs seed "$dir"
file_id=$(cat "$dir/file-id")
encrypted=$(cat "$dir/encrypted-token")
checksum=$(sha256sum "$dir/design.json" | cut -d' ' -f1)
forgejo_address=127.0.0.1:
start_forgejo() {
  "$engine" run -d --name "${1}_git" -e FORGEJO__database__DB_TYPE=sqlite3 -e FORGEJO__security__INSTALL_LOCK=true \
    -p "$forgejo_address:3000" -v "${1}_forgejo-data:/data" "${FORGEJO_IMAGE:-codeberg.org/forgejo/forgejo:11.0.8}" >/dev/null
  forgejo_address=$("$engine" port "${1}_git" 3000/tcp)
  forgejo_url="http://$forgejo_address"
  curl --retry 40 --retry-all-errors --retry-delay 1 -fsS "$forgejo_url/api/healthz" >/dev/null
}
start_forgejo "$src"
password=$(openssl rand -hex 24)
"$engine" exec --user git "${src}_git" forgejo admin user create --username recovery --email recovery@example.test \
  --password "$password" --must-change-password=false >/dev/null
curl -fsS -u "recovery:$password" -H 'Content-Type: application/json' -d '{"name":"context","private":true,"default_branch":"main"}' \
  "$forgejo_url/api/v1/user/repos" >/dev/null
mkdir "$dir/upstream"
git -C "$dir/upstream" init -qb main
git -C "$dir/upstream" config user.name 'Recovery fixture'
git -C "$dir/upstream" config user.email 'recovery@example.test'
mkdir -p "$dir/upstream/context/product/stories"
echo 'Evidence fixture' > "$dir/upstream/context/product/stories/refunds.md"
git -C "$dir/upstream" add .
git -C "$dir/upstream" commit -qm 'Initial story'
pin=$(git -C "$dir/upstream" rev-parse HEAD)
auth=$(printf 'recovery:%s' "$password" | base64 -w0)
git -C "$dir/upstream" -c "http.extraHeader=Authorization: Basic $auth" push -q "$forgejo_url/recovery/context.git" main
token=$(curl -fsS -u "recovery:$password" -H 'Content-Type: application/json' \
  -d '{"name":"drill","scopes":["all"]}' "$forgejo_url/api/v1/users/recovery/tokens" |
  node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).sha1')
git clone -q --bare "$dir/upstream" "$dir/recovered/context.git"
echo "Pinned revision $pin"
port=$("$engine" port "$src" 5432/tcp | head -1)
migrate() {
  DATABASE_URL="postgres://postgres:fixture@$("$engine" port "$1" 5432/tcp)/postgres" node "$2/packages/database/dist/migrate.js"
}
schema() {
  "$engine" exec "$1" psql -XAt -U postgres -c 'select max(created_at) from drizzle.__drizzle_migrations'
}
migrate "$src" "$base"
baseline=$(schema "$src")
[[ $baseline == 1797047175408 ]]
"$engine" exec -i "$src" psql -X -v ON_ERROR_STOP=1 -v checksum="$checksum" -v size="$(wc -c < "$dir/design.json")" -v file_id="$file_id" -v encrypted="$encrypted" -v pin="$pin" -v url="$dir/recovered/context.git" -U postgres <<'SQL'
BEGIN;
INSERT INTO users (name,email,password_hash) VALUES ('Reviewer','reviewer@example.test','fixture') RETURNING id AS uid \gset
INSERT INTO workspaces (name,slug,capabilities) VALUES ('Recovery','recovery','{core,product,delivery}') RETURNING id AS wid \gset
INSERT INTO workspace_memberships (workspace_id,user_id,roles) VALUES (:'wid',:'uid','{admin}');
INSERT INTO repository_connections (workspace_id,kind,url,ref,current_revision,status) VALUES (:'wid','context',:'url','main',:'pin','current') RETURNING id AS repo \gset
INSERT INTO context_index_runs (workspace_id,connection_id,revision,job_id,status,current) VALUES (:'wid',:'repo',:'pin','fixture','completed',true) RETURNING id AS run \gset
INSERT INTO indexed_context_artifacts (run_id,path,stable_id,title,markdown,authoritative,search_document)
 VALUES (:'run','context/product/stories/refunds.md','refunds','Refunds','Evidence fixture',true,'Refunds');
INSERT INTO analysis_sessions (workspace_id,requested_by_user_id,operation_id,origin,instruction,capabilities,execution_provenance,status,attempt_count)
 VALUES (:'wid',:'uid',gen_random_uuid(),'{"kind":"artifact","artifactId":"refunds"}','Review refund story','{core,product}','{"agent":"fixture","adapter":"fixture","provider":"fixture","model":"fixture"}','running',1) RETURNING id AS session \gset
INSERT INTO analysis_session_sources (workspace_id,analysis_session_id,kind,availability,connection_id,source_generation,revision,context_index_run_id)
 VALUES (:'wid',:'session','context','available',:'repo',1,:'pin',:'run');
INSERT INTO repository_connections (workspace_id,kind,url,ref,current_revision,status) VALUES (:'wid','primary_application',:'url','main',:'pin','current') RETURNING id AS code_repo \gset
INSERT INTO application_index_runs (workspace_id,connection_id,revision,source_url,source_ref,job_id,status,current,coverage)
 VALUES (:'wid',:'code_repo',:'pin',:'url','main','fixture','completed',true,
 '{"totalFileCount":0,"indexedFileCount":0,"excludedFileCount":0,"exclusionCounts":{"binary":0,"oversized":0,"generated":0,"ignored":0,"policyDenied":0,"symlink":0}}') RETURNING id AS code_run \gset
INSERT INTO analysis_session_sources (workspace_id,analysis_session_id,kind,availability,connection_id,source_generation,revision,application_index_run_id)
 VALUES (:'wid',:'session','code','available',:'code_repo',1,:'pin',:'code_run');
INSERT INTO audit_events (workspace_id,actor_id,action,target_type,target_id,request_id,outcome) VALUES (:'wid',:'uid','analysis_session.created','analysis_session',:'session','fixture','succeeded');
INSERT INTO job_outbox (queue,payload) VALUES ('analysis-session',jsonb_build_object('analysisSessionId', :'session'::text));
INSERT INTO penpot_connections (workspace_id,base_url,api_token_encrypted,account_id,account_name) VALUES (:'wid','https://design.example',:'encrypted',gen_random_uuid(),'Designer') RETURNING id AS design \gset
INSERT INTO penpot_sources (connection_id,file_id,name) VALUES (:'design',:'file_id','Refunds') RETURNING id AS source \gset
INSERT INTO penpot_snapshots (source_id,source_generation,source_revision,checksum,source_url,source_modified_at,objects,document_key,document_checksum,document_bytes)
 VALUES (:'source',1,'1',:'checksum','https://design.example',now(),'[]',concat('penpot/',:'wid','/',:'source','/',:'checksum','.json'),:'checksum',:size) RETURNING id AS snapshot \gset
INSERT INTO story_design_links (workspace_id,story_artifact_id,penpot_source_id,penpot_object_id,object_kind,object_name,source_url,pinned_snapshot_id,created_by_user_id)
 VALUES (:'wid','refunds',:'source',:'file_id','file','Refund dialog','https://design.example',:'snapshot',:'uid');
COMMIT;
SQL
DATABASE_URL="postgres://postgres:fixture@${port}/postgres" WERKLI_ARTIFACT_DIR="$dir/source-artifacts" CONCORD_ARTIFACT_DIR="$dir/source-artifacts" \
  node "$base/scripts/reference-recovery-artifacts-test.mjs" seed "$dir"
"$engine" cp "$dir/source-artifacts/." "$src:/artifacts/"
export WERKLI_WORKTREE_ROOT="$dir/worktrees"
export CONCORD_WORKTREE_ROOT="$WERKLI_WORKTREE_ROOT"
workbench() {
  WERKLI_ARTIFACT_DIR="$dir/$2-artifacts" CONCORD_ARTIFACT_DIR="$dir/$2-artifacts" FIXTURE_FORGE_URL="$forgejo_url" \
    DATABASE_URL="postgres://postgres:fixture@$("$engine" port "$1" 5432/tcp)/postgres" \
    node --env-file="$dir/$2.env" "$4/scripts/reference-recovery-workbench-test.mjs" "$3" "$dir"
}
FIXTURE_FORGE_TOKEN="$token" workbench "$src" source park "$base"
"$engine" cp "$WERKLI_WORKTREE_ROOT/." "$src:/worktrees/"
mv "$WERKLI_WORKTREE_ROOT" "$dir/offline-source-worktrees"
query="select s.id, a.markdown, u.email, j.id, e.action from analysis_sessions s join analysis_session_sources p on p.analysis_session_id=s.id join indexed_context_artifacts a on a.run_id=p.context_index_run_id join users u on u.id=s.requested_by_user_id join job_outbox j on j.payload->>'analysisSessionId'=s.id::text and j.queue='analysis-session' join audit_events e on e.target_id=s.id::text"
evidence() { "$engine" exec "$1" psql -XAt -U postgres -c "$query"; }
before=$(evidence "$src")
[[ $before == *'Evidence fixture'* ]]
backup=(bash scripts/reference-recovery.sh backup "$src" "$dir/bundle" "$dir/source.env" "$fingerprint" "$fingerprint")
restore=(bash scripts/reference-recovery.sh restore "$dst" "$dir/bundle" "$dir/restored.env" "$dir/signers.gpg" "$fingerprint")
if "${backup[@]}"; then echo "Live database accepted" >&2; exit 1; fi
"$engine" stop "${src}_penpot" >/dev/null
"$engine" stop "$src" "${src}_git" "${src}_designdb" "${src}_redis" >/dev/null
for volume in "${volumes[@]:1}"; do
  "$engine" run --rm -v "${src}_$volume:/data" "$image" sh -c 'echo "$1" > /data/fixture; chmod 640 /data/fixture; ln -s fixture /data/link' sh "$volume"
done
mkdir "$dir/acl-fixture"
setfacl -m 'u:1234:rwx,d:u:1000:rwx,d:u:1234:rwx,d:g::---,d:o::---' "$dir/acl-fixture"
tar --acls --numeric-owner --owner=1000 --group=1000 -C "$dir/acl-fixture" -cpf - . |
  "$engine" run -i --rm -v "${src}_artifact-data:/data" --entrypoint tar "$image" --acls --numeric-owner -C /data -xpf -
"${backup[@]}"
"$engine" rm "$src" "${src}_git" >/dev/null
start_db "$src"
start_forgejo "$src"
migrate "$src" .
upgraded=$(schema "$src")
[[ $upgraded -gt $baseline ]]
"$engine" cp "$src:/worktrees" "$WERKLI_WORKTREE_ROOT"
workbench "$src" source upgrade .
"$engine" stop "$src" "${src}_git" >/dev/null
mv "$WERKLI_WORKTREE_ROOT" "$dir/upgraded-worktrees"
mv "$dir/recovered" "$dir/upgraded-repo"
echo "PASS: upgraded $baseline to $upgraded. Stopped before worker dispatch."
if grep -aFq -- "$(cat "$dir/source.env")" "$dir/bundle/"*; then echo "Deployment key exposed in backup" >&2; exit 1; fi
cp "$dir/bundle/artifact-data.tar.gpg" "$dir/original"
echo 'damaged' >> "$dir/bundle/artifact-data.tar.gpg"
if "${restore[@]}"; then echo "Damaged volume accepted" >&2; exit 1; fi
mv "$dir/original" "$dir/bundle/artifact-data.tar.gpg"
for index in agentsview-12345678-0000-4000-8000-000000000002 agentsview-disabled; do
  orphan="${dst}_$index"
  "$engine" volume create "$orphan" >/dev/null
  if "${restore[@]}"; then echo "Restore accepted destination volume $orphan" >&2; exit 1; fi
  "$engine" volume rm "$orphan" >/dev/null
  orphan=
done
"${restore[@]}"
[[ $("$engine" volume inspect -f '{{index .Labels "com.docker.compose.volume"}}' "${dst}_agentsview-12345678-0000-4000-8000-000000000001") == agentsview-data ]]
cmp "$dir/source.env" "$dir/restored.env"
"$engine" run --rm --user 1234:1234 -v "${dst}_artifact-data:/data" "$image" sh -ec \
  'umask 077; mkdir /data/acl-probe; echo runner > /data/acl-probe/result'
"$engine" run --rm --user 1000:1000 -v "${dst}_artifact-data:/data" "$image" sh -ec \
  'grep -qx runner /data/acl-probe/result; echo app >> /data/acl-probe/result'
start_db "$dst"
[[ $(evidence "$dst") == "$before" ]]
"$engine" cp "$dst:/worktrees" "$WERKLI_WORKTREE_ROOT"
[[ $(schema "$dst") == "$baseline" ]]
"$engine" cp "$dst:/artifacts" "$dir/restored-artifacts"
verify_artifacts() {
  DATABASE_URL="postgres://postgres:fixture@$("$engine" port "$dst" 5432/tcp)/postgres" WERKLI_ARTIFACT_DIR="$dir/restored-artifacts" CONCORD_ARTIFACT_DIR="$dir/restored-artifacts" \
    node "$1/scripts/reference-recovery-artifacts-test.mjs" verify "$dir"
}
verify_artifacts "$base"
start_penpot "$dst"
DATABASE_URL="postgres://postgres:fixture@$("$engine" port "$dst" 5432/tcp)/postgres" \
  node --env-file="$dir/restored.env" scripts/reference-recovery-design-test.mjs verify "$dir"
mkdir "$dir/recovered"
start_forgejo "$dst"
curl -fsS -u "recovery:$password" "$forgejo_url/api/v1/repos/recovery/context/branches/main" > "$dir/branch.json"
node -e "require('node:assert/strict').equal(require(process.argv[1]).commit.id,process.argv[2])" "$dir/branch.json" "$pin"
git -c "http.extraHeader=Authorization: Basic $auth" clone -q --bare "$forgejo_url/recovery/context.git" "$dir/recovered/context.git"
git -C "$dir/recovered/context.git" fsck --full
[[ $(git -C "$dir/recovered/context.git" rev-parse main) == "$pin" ]]
workbench "$dst" restored rollback "$base"
echo "PASS: restored schema $baseline and reopened the parked call on $previous."
migrate "$dst" .
[[ $(schema "$dst") == "$upgraded" ]]
verify_artifacts .
workbench "$dst" restored answer .
workbench "$dst" restored reopen .
echo 'PASS: reopened the restored Workbench thread with one attributed answer and one resumed reply.'
echo 'Updated after recovery' >> "$dir/upstream/context/product/stories/refunds.md"
git -C "$dir/upstream" commit -qam 'Update story'
git -C "$dir/upstream" push -q "$dir/recovered/context.git" main
DATABASE_URL="postgres://postgres:fixture@$("$engine" port "$dst" 5432/tcp)/postgres" \
  node --env-file="$dir/restored.env" scripts/reference-recovery-sync-test.mjs "$dir" "$pin" "$(git -C "$dir/upstream" rev-parse HEAD)"
for volume in "${volumes[@]:1}"; do
  "$engine" run --rm -v "${dst}_$volume:/data:ro" "$image" sh -c \
    'test "$(cat /data/link)" = "$1" && test "$(readlink /data/link)" = fixture && test "$(stat -c %a /data/fixture)" = 640' sh "$volume"
done
echo 'PASS: restored PostgreSQL evidence, session, job, user and audit join; pinned design and command capture; deployment key; seven volume payloads, modes and symlinks. Rejected active writers and ciphertext damage.'
