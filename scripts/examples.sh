#!/usr/bin/env bash
# Writes the two example programs of the skill into its references, as Markdown. A package that
# is installed leaves out the packages inside it, so the skill carries its examples as text. With
# --check it fails when a file is not current. scripts/test-package.sh builds and tests the
# programs themselves, from skill-examples/native and skill-examples/web.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
status=0
write() {
  local name=$1 title=$2 intro=$3 out new file
  shift 3
  out=posthog/skill/references/example-$name.md
  new=$(mktemp)
  {
    printf '# %s\n\n%s\n\nWritten by scripts/examples.sh from `skill-examples/%s`, which CI builds.\n' "$title" "$intro" "$name"
    for file in "$@"; do
      case $file in *.js) language=js ;; *) language=blood ;; esac
      printf '\n## %s\n\n```%s\n' "$file" "$language"
      cat "skill-examples/$name/$file"
      printf '```\n'
    done
  } > "$new"
  if [ "${check:-}" = 1 ]; then
    diff -u "$out" "$new" || { echo "$out is not current: run scripts/examples.sh and commit it" >&2; status=1; }
  else
    cp "$new" "$out"
  fi
  rm -f "$new"
}
[ "${1:-}" != "--check" ] || check=1
write native "A native program" \
  "A server or command-line program with analytics, feature flags, caught errors, crash reports, logs and traces, and its tests." \
  package.blood main.blood main_tests.blood
write web "A WebAssembly module" \
  "A module with analytics, feature flags and caught errors, and the JavaScript that loads it." \
  package.blood main.blood load.js
exit $status
