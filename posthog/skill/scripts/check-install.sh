#!/bin/sh
# Checks that a package.blood installs the PostHog SDK with everything Blood asks for, and prints
# the lines that are missing. Usage: check-install.sh [DIR], where DIR holds package.blood.
# It reads the manifest as text and is a guide. `blood check` decides.
set -eu

dir=${1:-.}
[ -f "$dir/package.blood" ] || { echo "no package.blood in $dir" >&2; exit 2; }

# In a workspace the grants are in workspace.blood, in the package's folder or one above it.
grants="$dir/package.blood"
workspace=""
at=$(cd "$dir" && pwd)
while [ "$at" != "/" ]; do
  if [ -f "$at/workspace.blood" ]; then workspace="$at"; grants="$at/workspace.blood"; break; fi
  at=$(dirname "$at")
done

program='
function load(file,    line, text) {
  text = ""
  while ((getline line < file) > 0) { sub(/(^|[ \t])\/\/.*/, "", line); text = text " " line }
  close(file)
  return text
}
function squeezed(text) { gsub(/[ \t]/, "", text); return text }
# The first `kind { .. }` block of text that contains want, whatever the spacing, or "".
function block(text, kind, want,    from, at, depth, i, c, found) {
  want = squeezed(want)
  from = 1
  while ((at = index(substr(text, from), kind " {")) > 0) {
    at = from + at - 1
    depth = 0
    for (i = at; i <= length(text); i++) {
      c = substr(text, i, 1)
      if (c == "{") depth++
      if (c == "}" && --depth == 0) break
    }
    found = substr(text, at, i - at + 1)
    if (index(squeezed(found), want) > 0) return found
    from = at + 1
  }
  return ""
}
# What is between the brackets of `key: [ .. ]`, where `deps` is not the end of `test_deps`.
function items_of(text, key,    from, at, depth, i, c) {
  from = 1
  while ((at = index(substr(text, from), key ":")) > 0) {
    at = from + at - 1
    if (at == 1 || substr(text, at - 1, 1) !~ /[A-Za-z_]/) break
    from = at + 1
    at = 0
  }
  if (at == 0) return ""
  at = at + index(substr(text, at), "[") - 1
  depth = 0
  for (i = at; i <= length(text); i++) {
    c = substr(text, i, 1)
    if (c == "[") depth++
    if (c == "]" && --depth == 0) break
  }
  return substr(text, at + 1, i - at - 1)
}
function caps_line(list,    n, parts, i, out) {
  n = split(list, parts, " ")
  out = ""
  for (i = 1; i <= n; i++) out = out (i > 1 ? ", " : "") "." parts[i]
  return "caps: [" out "]"
}
function missing_caps(found, list,    n, parts, i, part) {
  part = found
  if (!sub(/.*caps:[ \t]*\[/, "", part)) return 1
  sub(/\].*/, "", part)
  part = part " "
  n = split(list, parts, " ")
  for (i = 1; i <= n; i++) if (index(part, "." parts[i] ",") == 0 && index(part, "." parts[i] " ") == 0) return 1
  return 0
}
function need(what, line) { printf "%s:\n    %s\n", what, line; bad = 1 }
# The tag of a dependency, or "" for one that is not installed from a tag.
function tag_of(found,    part) {
  part = found
  if (!sub(/.*tag:[ \t]*"/, "", part)) return ""
  sub(/".*/, "", part)
  return part
}
function dep(name, path, ffi, callback,    found, line) {
  found = block(package, "Dep", "name: \"" name "\"")
  line = "Dep { name: \"" name "\", source: .Git { url: \"https://github.com/PostHog/bloody-posthog.git\", tag: \"v0.14.0\", path: \"" path "\" }, " caps_line(ALL) (ffi ? ", allow_ffi: true" : "") (callback != "" ? ", allow_callbacks: [\"" callback "\"]" : "") " }"
  if (found == "") { need("add to `deps` in package.blood", line); return }
  if (tag_of(found) != "" && installed != "" && tag_of(found) != installed) need("the `" name "` dependency needs the tag of `posthog`", "tag: \"" installed "\"")
  if (missing_caps(found, ALL)) need("the `" name "` dependency needs", caps_line(ALL))
  if (ffi && found !~ /allow_ffi: *true/) need("the `" name "` dependency needs", "allow_ffi: true")
  # Blood asks for it only when the package is installed, not for a member of the same workspace.
  if (callback != "" && tag_of(found) != "" && (!match(found, /allow_callbacks:[^]]*\]/) || index(substr(found, RSTART, RLENGTH), "\"" callback "\"") == 0)) need("the `" name "` dependency needs", "allow_callbacks: [\"" callback "\"]")
}
function grant(via, list,    found, line) {
  found = block(granted, "Grant", "via:[" via "]")
  line = "Grant { via: [" via "], source: .Blood, " caps_line(list) " }"
  if (found == "") { need("add to `grants` in " grants_file, line); return }
  if (index(squeezed(found), "source:.Blood") == 0) need("the grant for " via " needs", "source: .Blood")
  if (missing_caps(found, list)) need("the grant for " via " needs", caps_line(list))
}
BEGIN {
  ALL = "Clock Env Fs Net Process Random Scheduler Stdio"
  HTTP = "Clock Fs Net Process Random Scheduler"
  # What the program itself may use. A dependency of its tests alone is not installed for it.
  package = items_of(load(ARGV[1]), "deps")
  if (mode == "members") {
    # Each quoted name, whether commas or line breaks separate them.
    rest = items_of(load(ARGV[1]), "members")
    while (match(rest, /"[^"]*"/)) {
      print substr(rest, RSTART + 1, RLENGTH - 2)
      rest = substr(rest, RSTART + RLENGTH)
    }
    exit
  }
  if (mode == "has") { exit block(package, "Dep", "name: \"" name "\"") == "" }
  # What follows is true for one version only, and would be wrong advice for another.
  installed = tag_of(block(package, "Dep", "name: \"posthog\""))
  if (installed != "" && installed != "v0.14.0") {
    print "the `posthog` dependency is at " installed ", and this skill is for v0.14.0:"
    print "    to stay at " installed ", read https://github.com/PostHog/bloody-posthog/tree/" installed "/posthog/skill instead"
    print "    to move to v0.14.0, follow references/upgrading.md of this skill before changing the tag"
    exit 1
  }
  granted = load(grants_file)
  ARGV[1] = ""
  dep("posthog", "posthog", 0)
  if (block(package, "Dep", "name: \"posthog.native\"") != "") dep("posthog.native", "native", 1)
  if (block(package, "Dep", "name: \"posthog.web\"") != "") dep("posthog.web", "web", 1, "posthog_web_host")
  # Blood takes one grant for each package, through the dependency that the program names itself.
  # In a workspace another member may name http, and the grants then start there.
  if (block(package, "Dep", "name: \"http\"") != "" || member_has_http) via = "\"http\""
  else { via = "\"posthog\", \"http\""; grant(via, HTTP) }
  grant(via ", \"schedule\"", "Clock")
  if (block(package, "Dep", "name: \"tls\"") == "" && !member_has_tls) grant(via ", \"tls\"", "Fs")
  grant(via ", \"tls.io\"", "Fs Net")
  if (block(package, "Dep", "name: \"posthog.otel\"") != "") {
    dep("posthog.otel", "otel", 0)
    if (block(package, "Dep", "name: \"otel\"") == "" && !member_has_otel) grant("\"posthog.otel\", \"otel\"", "Clock Env Random")
  }
  if (bad) { print "then run `blood pkg lock`"; exit 1 }
  print "ok: package.blood installs the PostHog SDK"
}'

member_has_http=0
member_has_otel=0
member_has_tls=0
if [ -n "$workspace" ]; then
  members=$(awk -v mode=members "$program" "$workspace/workspace.blood")
  while IFS= read -r member; do
    # A member may be a pattern, such as pkg/*, which is expanded inside the workspace alone.
    # Without IFS a path with a space stays one word, and `*` still expands.
    IFS=
    for manifest in "$workspace"/$member/package.blood; do
      [ -f "$manifest" ] || continue
      if awk -v mode=has -v name=http "$program" "$manifest"; then member_has_http=1; fi
      if awk -v mode=has -v name=otel "$program" "$manifest"; then member_has_otel=1; fi
      if awk -v mode=has -v name=tls "$program" "$manifest"; then member_has_tls=1; fi
    done
    unset IFS
  done <<MEMBERS
$members
MEMBERS
fi

awk -v grants_file="$grants" -v member_has_http="$member_has_http" -v member_has_otel="$member_has_otel" -v member_has_tls="$member_has_tls" "$program" "$dir/package.blood"
