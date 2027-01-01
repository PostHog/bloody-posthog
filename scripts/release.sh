#!/usr/bin/env bash
# Sets the version of the SDK everywhere a user or the build reads it, and names the section of
# CHANGELOG.md. Usage: scripts/release.sh X.Y.Z
#
# The version in posthog/package.blood is the one that counts: every other place is rewritten
# from it, and scripts/test-package.sh fails when one of them differs.
set -euo pipefail

new=${1:-}
[[ $new =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "usage: scripts/release.sh X.Y.Z" >&2; exit 2; }

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
old=$(sed -n 's/^ *version: "\(.*\)"/\1/p' posthog/package.blood)
[ "$old" != "$new" ] || { echo "the version is $new already" >&2; exit 1; }
grep -q '^## Unreleased$' CHANGELOG.md ||
  { echo "CHANGELOG.md has no \`## Unreleased\` section: describe the changes for users there first" >&2; exit 1; }

# What the build reads, and what users and coding agents copy the tag from.
files="
posthog/package.blood native/package.blood web/package.blood otel/package.blood posthog/config.blood web/posthog-crash.js
README.md posthog/README.md native/README.md web/README.md otel/README.md
posthog/skill/SKILL.md posthog/skill/references/error-tracking.md posthog/skill/references/platforms.md posthog/skill/references/traces.md
skill-examples/native/package.blood skill-examples/web/package.blood
posthog/skill/scripts/check-install.sh
"
pattern=${old//./\\.}
edited=$(mktemp)
trap 'rm -f "$edited"' EXIT
for file in $files; do
  grep -qF "$old" "$file" || { echo "$file does not mention $old: take it off the list in scripts/release.sh" >&2; exit 1; }
  sed "s/$pattern/$new/g" "$file" > "$edited"
  # Written into the file, which keeps its permissions.
  cat "$edited" > "$file"
done
sed "s/^## Unreleased$/## $new - $(date +%F)/" CHANGELOG.md > "$edited"
cat "$edited" > CHANGELOG.md
# The skill has the example programs as text, with their manifests.
scripts/examples.sh

# A place that this script does not know yet would stay at the old version.
left=$(git grep -lF "$old" -- . ':!CHANGELOG.md' ':!posthog/skill/migrations' ':!posthog/skill/references/upgrading.md' ':!scripts/test-migration.sh' ':!package.lock' ':!.github' || true)
[ -z "$left" ] || { echo "these files still mention $old: add them to scripts/release.sh, or use X.Y.Z in them" >&2; echo "$left" >&2; exit 1; }

echo "set the version to $new. Next: check CHANGELOG.md, run scripts/test-package.sh, and follow CONTRIBUTING.md"
