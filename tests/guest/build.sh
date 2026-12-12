#!/bin/bash
set -euo pipefail
umask 022

source_dir=$(dirname "$0")
if [[ ${2:-} != --image-only ]]; then
  mkdir -p fixture
  echo original > fixture/story
  truncate -s 32M base.raw
  mkfs.ext4 -q -d fixture base.raw
  fallocate -l 1G workspace.raw
  mkfs.ext4 -q -m 0 -E nodiscard workspace.raw
fi
if [[ $1 == --disks-only ]]; then exit 0; fi
mkdir -p root/{bin,dev,etc,proc,sys,workspace,base,tmp}
chmod 1777 root/tmp
install -m 755 "$source_dir/init" root/init
install -m 755 "$1" root/bin/pi-env
for tool in bash setpriv mount mkdir id ls diff chmod chown sleep node git; do
  install -m 755 "$(command -v "$tool")" "root/bin/$tool"
done
cc -Wall -Wextra -Werror -O2 "$source_dir/secret.c" -o root/bin/concord-secret
install -m 644 "$source_dir/destination.mjs" root/bin/concord-destination.mjs
if [[ ${2:-} == --browser || ${3:-} == --browser ]]; then
  qa=root/opt/concord/browser-qa
  mkdir -p "$qa/browsers" root/inputs/code root/etc/fonts
  cp "$source_dir"/../../apps/runner/browser-qa/{package*.json,*.mjs} "$qa/"
  npm ci --prefix "$qa" --omit=dev --ignore-scripts --no-audit --no-fund
  "$qa/node_modules/.bin/playwright" install --only-shell chromium
  revision=$(node -p "require('./$qa/node_modules/playwright/node_modules/playwright-core/browsers.json').browsers.find(b=>b.name==='chromium-headless-shell').revision")
  cp -r "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}/chromium_headless_shell-$revision" "$qa/browsers/"
  install -m 755 "$(command -v ip)" root/bin/ip
  install -Dm644 "$(fc-match -f '%{file}' sans)" root/usr/share/fonts/sans.ttf
  echo '<fontconfig><dir>/usr/share/fonts</dir><cachedir>/tmp/fonts</cachedir></fontconfig>' > root/etc/fonts/fonts.conf
fi
for file in root/bin/* ${qa:+"$qa"/browsers/*/*/chrome-headless-shell}; do
  if [[ $file != root/bin/pi-env && -x $file ]]; then
    ldd "$file" | awk '/=> \// {print $3} $1 ~ /^\// {print $1}'
  fi
done | sort -u | while read -r library; do
  install -D -m 755 "$library" "root$library"
done

install -m 755 "$source_dir/command" root/bin/concord-command
cd root
find . -print0 | cpio --null --owner=0:0 --quiet -o -H newc | gzip -1 > ../boot.cpio
