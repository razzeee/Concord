#!/usr/bin/env bash
set -eu
umask 077

if [[ $# -gt 2 || ! ${1:-} =~ ^([0-9a-f]{40}|latest)$ || ( $# = 2 && $1 = latest ) ]]; then
  echo "Usage: bash init-env.sh IMAGE_COMMIT [hostname]" >&2
  exit 1
fi
if [[ $# = 2 && ! $2 =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]]; then
  echo "Supply a hostname such as concord.example.org" >&2
  exit 1
fi

file=$(mktemp .env.XXXXXXXX)
trap 'rm -f "$file"' EXIT
{
  echo "CONCORD_IMAGE_TAG=$1"
  printf 'REPOSITORY_ENCRYPTION_KEY='
  openssl rand -base64 32
  for key in RUNNER_TOKEN CONCORD_DB_PASSWORD PENPOT_DB_PASSWORD PENPOT_SECRET_KEY; do
    printf '%s=' "$key"
    openssl rand -hex 32
  done
  if [ "$#" = 2 ]; then
    echo "WEB_ORIGIN=https://$2"
    echo "COOKIE_SECURE=true"
    echo "CONCORD_REGISTRATION_MODE=closed"
  fi
} > "$file"
ln -T "$file" .env
