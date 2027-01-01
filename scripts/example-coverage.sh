#!/usr/bin/env bash
# Fails when something public is neither used in example/ nor listed in scripts/example-coverage.txt,
# so that the demo keeps showing the whole SDK. A name is enough: it does not look at types.
set -euo pipefail

cd "$(dirname "$0")/.."
list=scripts/example-coverage.txt
code=$(mktemp)
trap 'rm -f "$code"' EXIT
git ls-files -co --exclude-standard example | grep -E '\.(blood|js|mjs|sh)$' | xargs cat > "$code"

status=0
# `Client.capture` of `pub fn Client.capture(..)`. Only the signatures, not the types below them.
names=$(awk '/^The public fields/ { exit } /^  pub (fn|layer|bundle) / { name = $3; sub(/[(<:].*/, "", name); print $2, name }' posthog/skill/references/api.txt | sort -u)
while read -r kind name; do
  case "$kind $name" in
    # A method is written after a value, and a constructor or a layer with its whole name.
    fn\ *.new | layer\ * | bundle\ *) pattern="\\b${name//./\\.}\\b" ;;
    fn\ *) pattern="\\b${name##*.}\\b *\\(" ;;
  esac
  reason=$(awk -v name="$name" '$1 == name { print "listed"; exit }' "$list")
  if grep -qE "$pattern" "$code"; then
    [ -z "$reason" ] || { echo "$name is used in example/: take it out of $list" >&2; status=1; }
  elif [ -z "$reason" ]; then
    echo "$name is not used in example/: show it there, or add it to $list with the reason" >&2
    status=1
  fi
done <<< "$names"
exit $status
