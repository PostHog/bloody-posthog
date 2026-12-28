#!/usr/bin/env bash
# Compiles every ```blood block of the README and the skill, so that the documentation cannot
# drift from the SDK. scripts/doc-snippets.awk says how a block becomes a file.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
trap 'rm -f snippets/s[0-9][0-9].blood' EXIT
rm -f snippets/s[0-9][0-9].blood
awk -v out=snippets -f scripts/doc-snippets.awk README.md skills/posthog/SKILL.md skills/posthog/references/*.md
count=$(ls snippets/s[0-9][0-9].blood | wc -l | tr -d ' ')
# Fewer files than this means that the script no longer finds the blocks.
[ "$count" -ge 25 ] || { echo "only $count documentation blocks were found" >&2; exit 1; }
blood check snippets
echo "compiled $count documentation blocks"
