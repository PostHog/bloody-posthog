#!/usr/bin/env bash
# Installs the SDK from a Git tag the way a user does, with the README's manifest and first
# example, and builds the result. Builds example/main.blood and the skill's examples the same way.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
version=$(sed -n 's/^ *version: "\(.*\)"/\1/p' "$root/posthog/package.blood")
grep -qF "LIB_VERSION: str = \"$version\"" "$root/posthog/config.blood" ||
  { echo "LIB_VERSION is not $version, the version in posthog/package.blood" >&2; exit 1; }
grep -qF "version: \"$version\"" "$root/web/package.blood" ||
  { echo "web/package.blood is not at $version, the version in posthog/package.blood" >&2; exit 1; }
[ "$(grep -oF "tag: \"v$version\"" "$root/README.md" | wc -l)" -eq 2 ] ||
  { echo "the README does not install v$version of both packages" >&2; exit 1; }
"$root/scripts/changelog.sh" "$version" > /dev/null
skill="$root/skills/posthog"
if ! grep -qF "SDK \`v$version\`" "$skill/SKILL.md" ||
  grep -rnE 'tag: "v|bloody-posthog/tree/v' "$skill" | grep -vE "(tag: \"|tree/)v${version//./\\.}[\"/]"; then
  echo "skills/posthog is not at $version, the version in posthog/package.blood" >&2; exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir "$work/sdk" "$work/app"
cp -R "$root/posthog" "$root/web" "$root/workspace.blood" "$root/README.md" "$work/sdk"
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

# The README's browser example. CI builds and runs one for WebAssembly in the `web` job.
mkdir "$work/web"
sed "s#https://github.com/PostHog/bloody-posthog.git#file://$work/sdk#" "$root/README.md" |
  awk '/^Dep \{$/ { on = 1 } on { print } /^}$/ { on = 0 }' > "$work/dep"
sed -e "/^    deps: \[/r $work/dep" -e '/^    entry:/d' -e 's/^    grants:/    ffi: Ffi { symbols: ["checkout"] }\n&/' package.blood |
  awk '{ gsub(/\\n/, "\n"); print }' > "$work/web/package.blood"
{ echo "namespace app"; awk '/^@export/ { on = 1 } /^```$/ { on = 0 } on' "$root/README.md"; } > "$work/web/main.blood"
cd "$work/web"
blood pkg lock
blood check

for name in native web; do
  cp -R "$skill/examples/$name" "$work/skill-$name"
  cd "$work/skill-$name"
  sed "s#https://github.com/PostHog/bloody-posthog.git#file://$work/sdk#" "$skill/examples/$name/package.blood" > package.blood
  blood pkg lock
  blood check
done
cd "$work/skill-native"
blood test
echo "installed and ran v$version"
