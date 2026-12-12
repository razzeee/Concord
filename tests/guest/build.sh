#!/bin/bash
set -euo pipefail
umask 022

source_dir=$(dirname "$0")
mkdir -p root/{bin,dev,etc,proc,sys,workspace,base,tmp} fixture
install -m 755 "$source_dir/init" root/init
install -m 755 "$1" root/bin/pi-env
if [[ ${2:-} != --image-only ]]; then
  cc -Wall -Wextra -Werror -O2 "$source_dir/limits.c" -o root/bin/limits
fi
for tool in bash setpriv mount mkdir id ls diff chown sleep; do
  install -m 755 "$(command -v "$tool")" "root/bin/$tool"
done
for file in root/bin/*; do
  if [[ $file != root/bin/pi-env ]]; then
    ldd "$file" | awk '/=> \// {print $3} $1 ~ /^\// {print $1}'
  fi
done | sort -u | while read -r library; do
  install -D -m 755 "$library" "root$library"
done

if [[ ${2:-} != --image-only ]]; then
  echo original > fixture/story
  truncate -s 32M base.raw
  mkfs.ext4 -q -d fixture base.raw
  fallocate -l 1G workspace.raw
  mkfs.ext4 -q -m 0 -E nodiscard workspace.raw
fi
cd root
find . -print0 | cpio --null --owner=0:0 --quiet -o -H newc > ../boot.cpio
