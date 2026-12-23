#!/usr/bin/env bash
# Cold backup and restore for the named volumes in compose.yaml.
set -euo pipefail
umask 077

die() { echo "$*" >&2; exit 1; }
[[ $# == 6 ]] || die "usage: $0 backup|reflink PROJECT BACKUP-DIR ENV-FILE RECIPIENT-FINGERPRINT SIGNER-FINGERPRINT | restore PROJECT BACKUP-DIR NEW-ENV-FILE SIGNER-KEYRING SIGNER-FINGERPRINT"
mode=$1 project=$2 bundle=$(realpath -m "$3") envfile=$(realpath -m "$4") key=$5 signer=$6
engine=${CONTAINER_ENGINE:-docker}
helper=${RECOVERY_IMAGE:-postgres:17}
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "Invalid Compose project"
[[ $signer =~ ^[0-9A-Fa-f]{40}$ ]] || die "Expected a full signing fingerprint"
core=(postgres-data artifact-data forgejo-data runner-cache worktree-data)
index_pattern='^agentsview-(data|[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12})$'
design=(penpot-db penpot-assets)
volumes=("${core[@]}")
started=$(date +%s)
stage=
snapshot=
created=()
finished=false
cleanup() {
  if [[ -n $snapshot ]]; then
    "$engine" volume rm "$snapshot" >/dev/null || echo "Remove temporary plaintext volume $snapshot" >&2
  fi
  if [[ $finished != true ]]; then
    for volume in "${created[@]}"; do "$engine" volume rm "$volume" >/dev/null || true; done
  fi
  if [[ -n $stage ]]; then rm -rf -- "$stage"; fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

volume_exists() { "$engine" volume inspect "${project}_$1" >/dev/null 2>&1; }
require_stopped() {
  local users
  users=$("$engine" ps -q --filter "volume=${project}_$1")
  [[ -z $users ]] || die "Stop all writers first: ${project}_$1 is mounted in a running container"
}
encrypt() { gpg --batch --trust-model always --recipient "$key" --output "$1" --encrypt; }
decrypt() { gpg --batch --quiet --decrypt "$1"; }

if [[ $mode == backup || $mode == reflink ]]; then
  [[ ! -e $bundle && -r $envfile && -f $envfile ]] || die "Choose a new backup directory and a readable deployment env file"
  [[ $key =~ ^[0-9A-Fa-f]{40}$ ]] || die "Expected a full recipient fingerprint"
  stage=$(mktemp -d "${bundle}.partial.XXXXXXXX")
  names=$("$engine" volume ls -q)
  while IFS= read -r name; do
    volume=${name#"${project}_"}
    if [[ $volume != "$name" && $volume =~ $index_pattern ]]; then volumes+=("$volume"); fi
  done <<< "$names"
  if volume_exists penpot-db || volume_exists penpot-assets; then volumes+=("${design[@]}"); fi
  for volume in "${volumes[@]}"; do
    volume_exists "$volume" || die "Missing ${project}_$volume"
    require_stopped "$volume"
  done
  encrypt "$stage/deployment.env.gpg" < "$envfile"
  if [[ $mode == reflink ]]; then
    owner=$(cat /proc/sys/kernel/random/uuid)
    name="werkli_capture_$owner"
    "$engine" volume create --label "werkli.capture=$owner" "$name" >/dev/null
    [[ $("$engine" volume inspect -f '{{index .Labels "werkli.capture"}}' "$name") == "$owner" ]] || die "Temporary volume claimed concurrently"
    snapshot=$name
    mounts=()
    for volume in "${volumes[@]}"; do
      mounts+=(-v "${project}_$volume:/source/$volume:ro")
    done
    "$engine" run --rm --network none --read-only --user 0 --security-opt no-new-privileges \
      "${mounts[@]}" -v "$snapshot:/capture:rw" --entrypoint sh "$helper" -ec \
      'for volume do cp -a --reflink=always "/source/$volume" "/capture/$volume"; done' sh "${volumes[@]}"
    for volume in "${volumes[@]}"; do require_stopped "$volume"; done
    echo "Capture complete after $(( $(date +%s) - started )) seconds. Source may resume. Backup still pending."
  fi
  for volume in "${volumes[@]}"; do
    source="${project}_$volume"
    path=/volume
    if [[ -n $snapshot ]]; then
      source=$snapshot
      path="/volume/$volume"
    fi
    "$engine" run --rm --network none --read-only --user 0 --security-opt no-new-privileges \
      -v "$source:/volume:ro" --entrypoint tar "$helper" --acls --numeric-owner -C "$path" -cpf - . | encrypt "$stage/$volume.tar.gpg"
  done
  if [[ -n $snapshot ]]; then
    "$engine" volume rm "$snapshot" >/dev/null
    snapshot=
  else
    for volume in "${volumes[@]}"; do require_stopped "$volume"; done
  fi
  (cd "$stage" && sha256sum -- *.gpg > SHA256SUMS)
  gpg --batch --local-user "$signer" --output "$stage/SHA256SUMS.sig" --detach-sign "$stage/SHA256SUMS"
  mv -Tn -- "$stage" "$bundle"
  [[ ! -d $stage ]] || die "Backup destination was claimed concurrently"
  stage=
elif [[ $mode == restore ]]; then
  [[ -d $bundle && -f $key && ! -e $envfile && ! -L $envfile ]] || die "Expected a backup, a trusted signing keyring and a new env file"
  status=$(gpgv --keyring "$(realpath "$key")" --status-fd 1 "$bundle/SHA256SUMS.sig" "$bundle/SHA256SUMS")
  awk -v signer="${signer^^}" '$2=="VALIDSIG" && ($3==signer || $NF==signer) { valid=1 } END { exit !valid }' <<< "$status" || die "Unexpected backup signer"
  # Older signed bundles restore to their original MinIO deployment layout.
  if grep -Eq '^[0-9a-f]{64}  minio-data\.tar\.gpg$' "$bundle/SHA256SUMS"; then
    volumes=(postgres-data minio-data forgejo-data runner-cache worktree-data)
  fi
  while read -r hash file; do
    volume=${file%.tar.gpg}
    if [[ $file != "$volume" && $volume =~ $index_pattern ]]; then volumes+=("$volume"); fi
  done < "$bundle/SHA256SUMS"
  if [[ -e $bundle/penpot-db.tar.gpg || -e $bundle/penpot-assets.tar.gpg ]]; then volumes+=("${design[@]}"); fi
  files=(deployment.env.gpg)
  for volume in "${volumes[@]}"; do files+=("$volume.tar.gpg"); done
  # Calculate only known filenames, never paths taken from the manifest.
  (cd "$bundle" && LC_ALL=C sha256sum -- "${files[@]}" | LC_ALL=C sort -k2) |
    diff - <(LC_ALL=C sort -k2 "$bundle/SHA256SUMS") || die "Backup integrity check failed"
  for volume in "${volumes[@]}" "${core[@]}" agentsview-data agentsview-disabled minio-data "${design[@]}"; do
    if volume_exists "$volume"; then die "Refusing to overwrite ${project}_$volume"; fi
  done
  names=$("$engine" volume ls -q)
  while IFS= read -r name; do
    volume=${name#"${project}_"}
    if [[ $volume != "$name" && $volume =~ $index_pattern ]]; then die "Destination already contains $name"; fi
  done <<< "$names"
  stage=$(mktemp -d "$(dirname "$envfile")/.werkli-restore.XXXXXXXX")
  decrypt "$bundle/deployment.env.gpg" > "$stage/deployment.env"
  for volume in "${volumes[@]}"; do
    name="${project}_$volume"
    # Docker volume create can return an existing volume. Check a unique label
    # before writing, and only clean up volumes created by this restore.
    owner=$(cat /proc/sys/kernel/random/uuid)
    volume_key=$volume
    if [[ $volume =~ $index_pattern ]]; then volume_key=agentsview-data; fi
    "$engine" volume create --label "werkli.restore=$owner" --label "com.docker.compose.project=$project" \
      --label "com.docker.compose.volume=$volume_key" "$name" >/dev/null
    [[ $("$engine" volume inspect -f '{{index .Labels "werkli.restore"}}' "$name") == "$owner" ]] || die "Destination volume claimed concurrently"
    created+=("$name")
    decrypt "$bundle/$volume.tar.gpg" | "$engine" run --rm -i --network none --read-only --user 0 \
      --security-opt no-new-privileges -v "$name:/volume:rw" --entrypoint tar "$helper" --acls --numeric-owner -C /volume -xpf -
  done
  ln "$stage/deployment.env" "$envfile"
else
  die "Expected backup or restore"
fi
finished=true
echo "$mode complete: ${#volumes[@]} volumes and deployment environment; $(( $(date +%s) - started )) seconds"
