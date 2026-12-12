#!/bin/bash
set -euo pipefail

cd "$1"
[[ $(<story) == two ]]
[[ $(<direct) == overwrite ]]
[[ $(<existing) == updated ]]
[[ $(<untouched) == original ]]
[[ ! -e unattributed && ! -e bypass && ! -e fork-only ]]
git diff --no-ext-diff --no-textconv HEAD -- story direct existing untouched |
  grep '^+[^+]' |
  diff -u <(printf '%s\n' +overwrite +updated +two +original) -
