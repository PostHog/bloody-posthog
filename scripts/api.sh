#!/usr/bin/env bash
# Writes the public API of the four packages to posthog/skill/references/api.txt: one signature
# a line with the first sentence of its documentation, then the types with public fields, then what
# the JavaScript loaders of posthog.web document. With --check it fails when the file is not
# current, so a change of the public API shows up in the diff of a pull request.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
out=posthog/skill/references/api.txt
new=$(mktemp)
trap 'rm -f "$new"' EXIT

# Prints the signatures without the namespace of the package, which the file above them tells.
signatures() {
  blood map --sig "$@" | sed -E 's/^(  pub [a-z ]*)posthog\.((native|web|otel)\.)?/\1/'
}

{
  echo "The public API of posthog, posthog.native, posthog.web and posthog.otel, written by scripts/api.sh."
  echo "For the whole documentation of one item: blood show --docs posthog.Client.capture"
  echo
  signatures --docs posthog/*.blood native/*.blood web/*.blood otel/*.blood |
    awk '/_tests\.blood:$/ { skip = 1; next } /^[^ ]/ { skip = 0; file = $0; next }
         skip || / impl / || !/^  pub / { next }
         file != "" { print file; file = "" } { print }'
  echo
  echo "The public fields, variants and operations of the types above:"
  for dir in posthog native web otel; do
    case $dir in posthog) namespace=posthog ;; *) namespace=posthog.$dir ;; esac
    # Only what the block above lists, so that nothing private is shown.
    for name in $(signatures $dir/*.blood | awk '/_tests\.blood:$/ { skip = 1; next } /^[^ ]/ { skip = 0; next }
        !skip && /^  pub (shareable )?(extern )?(struct|enum|service) / { for (i = 2; i <= NF; i++) if ($i ~ /^(struct|enum|service)$/) print $(i + 1) }' | LC_ALL=C sort); do
      # Without the private fields and their documentation.
      body=$(blood show "$namespace.$name" | sed -e 's/^ *[0-9]* | //' -e '/^namespace /d' |
        awk '/^    \/\/\// { held = held $0 "\n"; next } /^    priv / { held = ""; next } { printf "%s%s\n", held, $0; held = "" }')
      printf '\n%s\n' "$body"
    done
  done
  echo
  echo "The JavaScript loaders of posthog.web, which are in the folder of the installed package"
  echo "(blood pkg info posthog.web). Each function that has a documentation comment:"
  for file in web/*.js; do
    echo "$file:"
    # The declaration after each /** .. */, at its own depth, with the text of the comment.
    awk '/^ *\/\*\*/ { doc = ""; on = 1 }
         on { line = $0; sub(/^ *\/?\*+\/? ?/, "", line); sub(/ *\*\/ *$/, "", line)
              if (line != "") doc = doc (doc == "" ? "" : " ") line
              if ($0 ~ /\*\//) { on = 0; held = 1 }
              next }
         held { held = 0; line = $0; sub(/ *\{ *$/, "", line); sub(/ *=> .*$/, "", line); printf "  %s  // %s\n", line, doc }' "$file"
  done
} > "$new"
if [ "${1:-}" = "--check" ]; then
  diff -u "$out" "$new" || { echo "the public API changed: run scripts/api.sh and commit $out" >&2; exit 1; }
else
  cp "$new" "$out"
fi
