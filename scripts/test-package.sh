#!/usr/bin/env bash
# Installs the SDK from a Git tag the way a user does, with the README's manifest and first
# example, and builds the result. Builds example/main.blood and the skill's examples the same way.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)

# Fails when a place that names the version differs from posthog/package.blood, in the checkout at $1.
check_versions() {
  local at=$1 version skill
  version=$(sed -n 's/^ *version: "\(.*\)"/\1/p' "$at/posthog/package.blood")
  grep -qF "LIB_VERSION: str = \"$version\"" "$at/posthog/config.blood" ||
    { echo "LIB_VERSION is not $version, the version in posthog/package.blood" >&2; return 1; }
  grep -qF "LIB_VERSION = \"$version\"" "$at/web/posthog-crash.js" ||
    { echo "LIB_VERSION in web/posthog-crash.js is not $version, the version in posthog/package.blood" >&2; return 1; }
  for member in native web otel; do
    grep -qF "version: \"$version\"" "$at/$member/package.blood" ||
      { echo "$member/package.blood is not at $version, the version in posthog/package.blood" >&2; return 1; }
  done
  [ "$(grep -oF "tag: \"v$version\"" "$at/README.md" | wc -l)" -eq 4 ] ||
    { echo "the README does not install v$version of all four packages" >&2; return 1; }
  "$at/scripts/changelog.sh" "$version" > /dev/null
  for readme in posthog native web otel; do
    grep -qF "tree/v$version#readme" "$at/$readme/README.md" ||
      { echo "$readme/README.md is not at $version, the version in posthog/package.blood" >&2; return 1; }
  done
  skill="$at/posthog/skill"
  if ! grep -qF "SDK \`v$version\`" "$skill/SKILL.md" ||
    grep -rnE 'tag: "v|bloody-posthog/tree/v' "$skill" | grep -vE "(tag: \"|tree/)v${version//./\\.}[\"/]"; then
    echo "posthog/skill is not at $version, the version in posthog/package.blood" >&2; return 1
  fi
}

check_versions "$root"
version=$(sed -n 's/^ *version: "\(.*\)"/\1/p' "$root/posthog/package.blood")
skill="$root/posthog/skill"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# scripts/release.sh sets every place that the check above reads. Tried on a copy of what Git
# tracks, with a version that no release has.
mkdir "$work/release"
git -C "$root" checkout-index -a --prefix="$work/release/"
git -C "$work/release" init -q
git -C "$work/release" add -A
grep -q '^## Unreleased$' "$work/release/CHANGELOG.md" ||
  { awk 'NR == 4 { print "## Unreleased\n\n- Changed: nothing.\n" } { print }' "$root/CHANGELOG.md" > "$work/release/CHANGELOG.md"; }
"$work/release/scripts/release.sh" 99.98.97 > /dev/null
check_versions "$work/release"
[ "$(sed -n 's/^ *version: "\(.*\)"/\1/p' "$work/release/posthog/package.blood")" = 99.98.97 ]

mkdir "$work/sdk" "$work/app"
cp -R "$root/posthog" "$root/native" "$root/web" "$root/otel" "$root/workspace.blood" "$root/README.md" "$work/sdk"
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
"$skill/scripts/check-install.sh" .
# The script names what a manifest is missing.
sed -e '/\.Stdio\]$/s/, \.Stdio//' -e '/"tls.io"/d' package.blood > "$work/broken.blood"
mkdir "$work/broken" && mv "$work/broken.blood" "$work/broken/package.blood"
# In a workspace, the grants may start at another member's own `http` dependency.
"$skill/scripts/check-install.sh" "$root/example/web"
if "$skill/scripts/check-install.sh" "$work/broken" > "$work/missing"; then
  echo "check-install.sh accepted a manifest without .Stdio and the tls.io grant" >&2; exit 1
fi
grep -qF 'caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]' "$work/missing"
grep -qF 'Grant { via: ["posthog", "http", "tls.io"], source: .Blood, caps: [.Fs, .Net] }' "$work/missing"
# `posthog.otel` needs a grant for `otel`, and none when the program depends on `otel` itself.
mkdir "$work/no-otel" "$work/own-otel"
otel_dep='Dep { name: "posthog.otel", source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v'$version'", path: "otel" }, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }'
awk -v dep="$otel_dep" '{ print } /^    deps: \[/ { print "        " dep }' package.blood > "$work/no-otel/package.blood"
if "$skill/scripts/check-install.sh" "$work/no-otel" > "$work/missing"; then
  echo "check-install.sh accepted posthog.otel without a grant for otel" >&2; exit 1
fi
grep -qF 'Grant { via: ["posthog.otel", "otel"], source: .Blood, caps: [.Clock, .Env, .Random] }' "$work/missing"
awk '{ print } /^    deps: \[/ { print "        Dep { name: \"otel\", source: .Blood, caps: [.Clock, .Env, .Random] }" }' "$work/no-otel/package.blood" > "$work/own-otel/package.blood"
"$skill/scripts/check-install.sh" "$work/own-otel"
# A program that depends on `tls` itself needs no grant for it.
mkdir "$work/own-tls"
sed -e '/"tls"/d' -e 's/^    deps: \[/&\n        Dep { name: "tls", source: .Blood, caps: [.Fs] }/' package.blood |
  awk '{ gsub(/\\n/, "\n"); print }' > "$work/own-tls/package.blood"
"$skill/scripts/check-install.sh" "$work/own-tls"
# A manifest from before Blood 0.0.27 has grants without a source.
mkdir "$work/no-source"
sed -e '/Grant/s/ source: \.Blood,//' package.blood > "$work/no-source/package.blood"
if "$skill/scripts/check-install.sh" "$work/no-source" > "$work/missing"; then
  echo "check-install.sh accepted grants without a source" >&2; exit 1
fi
grep -qF 'source: .Blood' "$work/missing"
# Grants that start at `http` are no use to a package that does not depend on it.
mkdir "$work/unreachable"
sed -e '/via: \["posthog", "http"\]/d' -e 's/via: \["posthog", "http", /via: ["http", /' package.blood > "$work/unreachable/package.blood"
if "$skill/scripts/check-install.sh" "$work/unreachable" > "$work/missing"; then
  echo "check-install.sh accepted grants through a dependency that the package does not have" >&2; exit 1
fi
grep -qF 'Grant { via: ["posthog", "http"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }' "$work/missing"
# The same in a workspace where no member depends on `http`.
mkdir -p "$work/shared/app"
sed -e '/grants: \[/,/^    \]/d' package.blood > "$work/shared/app/package.blood"
{ echo 'Workspace {'; echo '    members: ["app"]'; sed -n '/grants: \[/,/^    \]/p' "$work/unreachable/package.blood"; echo '}'; } > "$work/shared/workspace.blood"
if "$skill/scripts/check-install.sh" "$work/shared/app" > "$work/missing"; then
  echo "check-install.sh accepted workspace grants through a dependency that no member has" >&2; exit 1
fi
# With a member next to it that does, written without spaces, those grants are right.
mkdir "$work/shared/network"
printf 'Package {\n    name: "network"\n    deps: [Dep { name: "http", source: .Blood }]\n}\n' > "$work/shared/network/package.blood"
sed -i.bak 's/members: \["app"\]/members: ["app","network"]/' "$work/shared/workspace.blood"
"$skill/scripts/check-install.sh" "$work/shared/app"
# And with one member on a line.
awk '/members:/ { print "    members: ["; print "        \"app\""; print "        \"network\""; print "    ]"; next } { print }' \
  "$work/shared/workspace.blood" > "$work/shared/lines" && mv "$work/shared/lines" "$work/shared/workspace.blood"
"$skill/scripts/check-install.sh" "$work/shared/app"
# A dependency of the tests alone does not install the SDK for the program.
mkdir "$work/tests-only"
sed -e 's/^    deps: \[/    test_deps: [/' package.blood > "$work/tests-only/package.blood"
if "$skill/scripts/check-install.sh" "$work/tests-only" > "$work/missing"; then
  echo "check-install.sh accepted a package that has the SDK only in test_deps" >&2; exit 1
fi
grep -qF 'add to `deps` in package.blood' "$work/missing"
# The advice is that of one version, so another one is named instead of checked.
mkdir "$work/older" "$work/mixed"
sed -e 's/tag: "v[0-9.]*"/tag: "v0.11.0"/' package.blood > "$work/older/package.blood"
if "$skill/scripts/check-install.sh" "$work/older" > "$work/missing"; then
  echo "check-install.sh accepted a manifest of another version" >&2; exit 1
fi
grep -qF 'is at v0.11.0' "$work/missing"
grep -qF 'references/upgrading.md' "$work/missing"
! grep -qF 'Grant {' "$work/missing" || { echo "check-install.sh gave the advice of this version to another one" >&2; exit 1; }
sed -e '/path: "native"/s/tag: "v[0-9.]*"/tag: "v0.11.0"/' "$root/example/skill-native/package.blood" > "$work/mixed/package.blood"
if "$skill/scripts/check-install.sh" "$work/mixed" > "$work/missing"; then
  echo "check-install.sh accepted posthog.native at another tag than posthog" >&2; exit 1
fi
grep -qF 'the `posthog.native` dependency needs the tag of `posthog`' "$work/missing"
grep -qF 'tag: "v' "$work/missing"
blood pkg lock
blood check
# The installed package has the skill of its version. The cache is elsewhere on Windows.
cache=${BLOOD_PKG_CACHE:-$HOME/.cache/blood/v1/pkgs}
hash=$(grep -A8 'name: "posthog"' package.lock | sed -n 's/.*hash: "blake3:\(.*\)"/\1/p' | head -1)
if [ -d "$cache/$hash" ]; then
  grep -qF "tree/v$version#readme" "$cache/$hash/README.md"
  grep -qF "SDK \`v$version\`" "$cache/$hash/skill/SKILL.md"
  [ -f "$cache/$hash/skill/references/api.txt" ] && [ -f "$cache/$hash/skill/references/example-native.md" ]
fi
# The READMEs copy the skill from the folder that this prints.
installed=$(blood pkg info posthog | tr -d '\r' | sed -n 's/^ *cached: //p')
[ -f "$installed/skill/SKILL.md" ] || { echo "\`blood pkg info posthog\` does not print where the skill is" >&2; exit 1; }
# With what an upgrade needs: the guide, and every rule file that it names.
[ -f "$installed/skill/references/upgrading.md" ] || { echo "the installed skill has no upgrading.md" >&2; exit 1; }
for rules in $(grep -oE 'to-[0-9.]+\.rules' "$root/posthog/skill/references/upgrading.md" | sort -u); do
  [ -f "$installed/skill/migrations/$rules" ] || { echo "the installed skill has no migrations/$rules, which upgrading.md names" >&2; exit 1; }
done
blood build app.main -o "$work/out"
blood build example.main -o "$work/example"
env -u POSTHOG_PROJECT_TOKEN "$work/out" 2>&1 | grep -F "no project token"
# The SDK names the request it could not make, and what to change.
POSTHOG_PROJECT_TOKEN=phc_test POSTHOG_HOST=http://127.0.0.1:9 POSTHOG_DEBUG=1 "$work/out" > "$work/log" 2>&1
grep -qF 'debug: queued "Signed Up"' "$work/log"
grep -qF '(http_not_allowed)' "$work/log"
grep -qF '`host` must start with https://' "$work/log"

# The README's freestanding and WASI exports. CI runs both targets in the `web` job.
mkdir "$work/web"
sed "s#https://github.com/PostHog/bloody-posthog.git#file://$work/sdk#" "$root/README.md" |
  awk '/^Dep \{$/ { on = 1; dep = "" } on { dep = dep $0 "\n" } /^}$/ { if (on && dep ~ /posthog\.web/) printf "%s", dep; on = 0 }' > "$work/dep"
sed -e "/^    deps: \[/r $work/dep" -e '/^    entry:/d' -e 's/^    grants:/    ffi: Ffi { symbols: ["checkout", "checkout_by_id", "connect_client", "track", "pay_now"] }\n&/' package.blood |
  awk '{ gsub(/\\n/, "\n"); print }' > "$work/web/package.blood"
{ echo "namespace app"; awk '/^@export/ { on = 1 } /^```$/ { on = 0 } on' "$root/README.md"; } > "$work/web/main.blood"
cd "$work/web"
blood pkg lock
blood check
# The READMEs copy the loader files from the folder that this prints.
loaders=$(blood pkg info posthog.web | tr -d '\r' | sed -n 's/^ *cached: //p')
for file in "$root"/web/*.js; do
  cmp "$file" "$loaders/$(basename "$file")"
done
mkdir "$work/no-callback"
grep -v 'allow_callbacks' package.blood > "$work/no-callback/package.blood"
if "$skill/scripts/check-install.sh" "$work/no-callback" > "$work/missing"; then
  echo "check-install.sh accepted posthog.web without its callback" >&2; exit 1
fi
grep -qF 'allow_callbacks: ["posthog_web_host"]' "$work/missing"

for name in native web; do
  cp -R "$root/example/skill-$name" "$work/skill-$name"
  cd "$work/skill-$name"
  sed "s#https://github.com/PostHog/bloody-posthog.git#file://$work/sdk#" "$root/example/skill-$name/package.blood" > package.blood
  "$skill/scripts/check-install.sh" .
  blood pkg lock
  blood check
done
cd "$work/skill-native"
blood test
# The README's program with the `otel` package, installed the same way.
cp -R "$work/app" "$work/with-otel"
cd "$work/with-otel"
sed "s#https://github.com/PostHog/bloody-posthog.git#file://$work/sdk#" "$work/own-otel/package.blood" > package.blood
cat > main.blood <<'PROGRAM'
namespace app

fn charge(client: posthog.Client) needs { posthog.Services } fails { std.os.Errno } {
    let tracer = otel.Tracer.new(otel.TracerConfig {})?
    if tracer.start_now("charge", .Client).finish_now() is .Some(done) { let _ = client.capture_span(posthog.otel.record(done)) }
}

pub fn main() fails { std.os.Errno } {
    provide { posthog.Live } {
        let client = posthog.Client.new(traces: .Some(posthog.TracesConfig {}))
        defer client.shutdown()
        charge(client)?
    }
}
PROGRAM
rm -f example.blood
blood pkg lock
blood check
echo "installed and ran v$version"
