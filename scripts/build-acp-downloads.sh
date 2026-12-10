#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
pnpm --filter @concord/contracts build
downloads="$PWD/apps/web/src/downloads"
mkdir -p "$downloads"
stage=$(mktemp -d "$downloads/.build-XXXXXX")
trap 'rm -rf "$stage"' EXIT

platforms=$(node -p "Object.keys(require('./apps/web/src/acp-platforms.json')).join(' ')")
for platform in $platforms; do
  target=$platform
  case "$platform" in linux-x64|windows-x64) target=$platform-baseline ;; esac
  name=concord-acp
  if [ "$platform" = windows-x64 ]; then name=concord-acp.exe; fi
  bun build --compile --target="bun-$target" packages/acp-bridge/src/cli.ts --outfile "$stage/$name"
  archive="concord-acp-$platform.zip"
  (cd "$stage" && zip -q -1 "$archive" "$name")
  mv "$stage/$archive" "$downloads/$archive"
done
