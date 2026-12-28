#!/usr/bin/env bash
# Prints the notes of a version from CHANGELOG.md. Usage: scripts/changelog.sh 0.7.0
set -euo pipefail

notes=$(awk -v version="$1" '/^## / { on = $2 == version; next } on' "$(dirname "$0")/../CHANGELOG.md" | sed '/./,$!d')
[ -n "$notes" ] || { echo "CHANGELOG.md has no notes for $1" >&2; exit 1; }
printf '%s\n' "$notes"
