#!/usr/bin/env bash
# Installs the SDK from a Git tag the way a user does, with the README's manifest and first
# example, and builds the result. Builds example/main.blood the same way.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
version=$(sed -n 's/^ *version: "\(.*\)"/\1/p' "$root/posthog/package.blood")
grep -qF "LIB_VERSION: str = \"$version\"" "$root/posthog/config.blood" ||
  { echo "LIB_VERSION is not $version, the version in posthog/package.blood" >&2; exit 1; }
grep -qF "tag: \"v$version\"" "$root/README.md" ||
  { echo "the README does not install v$version" >&2; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir "$work/sdk" "$work/app"
cp -R "$root/posthog" "$root/workspace.blood" "$root/README.md" "$work/sdk"
git -C "$work/sdk" init -q
git -C "$work/sdk" add -A
git -C "$work/sdk" -c user.name=ci -c user.email=ci@localhost -c commit.gpgsign=false commit -qm "v$version"
git -C "$work/sdk" -c tag.gpgsign=false tag "v$version"

# The nth ```blood block of the README.
block() { awk -v want="$1" '/^```blood$/ { n++; on = 1; next } /^```$/ { on = 0 } on && n == want' "$root/README.md"; }
block 1 | sed "s#https://github.com/PostHog/bloody-posthog.git#file://$work/sdk#" > "$work/app/package.blood"
block 2 > "$work/app/main.blood"
cp "$root/example/main.blood" "$work/app/example.blood"

cd "$work/app"
export BLOOD_PKG_ALLOW_LOCAL=1
blood pkg lock
blood check
blood build app.main -o "$work/out"
blood build example.main -o "$work/example"
env -u POSTHOG_PROJECT_TOKEN "$work/out" 2>&1 | grep -F "no project token"
echo "installed and ran v$version"
