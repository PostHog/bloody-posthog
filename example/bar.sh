#!/usr/bin/env bash
# Builds the Bloody Mary Bar and opens it on http://127.0.0.1:8080. Needs POSTHOG_PROJECT_TOKEN, and
# POSTHOG_HOST for a project that is not in the US. `example/bar.sh build` only builds, and
# `example/bar.sh run` only opens. BAR_TARGET builds the programs for another target.
set -euo pipefail

cd "$(dirname "$0")/.."
bin=example/build
page=example/page/dist

build() {
  local target=()
  [ -z "${BAR_TARGET:-}" ] || target=(--target "$BAR_TARGET")
  mkdir -p "$bin" "$page"
  blood build kitchen.main --release --symbols ${target[@]+"${target[@]}"} -o "$bin/kitchen"
  blood build barserver.main --release --symbols ${target[@]+"${target[@]}"} -o "$bin/server"
  blood build barkeep.main --release --symbols ${target[@]+"${target[@]}"} -o "$bin/barkeep"
  blood build posthog_supervise.main --release ${target[@]+"${target[@]}"} -o "$bin/posthog-supervise"
  blood build barpage --release --symbols --emit cdylib --target wasm32-unknown-unknown -o "$page/bar.wasm"
  cp example/page/{index.html,style.css,app.js,worker.js} web/posthog*.js "$page"
}
[ "${1:-}" = run ] || build
[ "${1:-}" != build ] || exit 0

: "${POSTHOG_PROJECT_TOKEN:?is not set}"
export BAR_RUN_ID=${BAR_RUN_ID:-$(date +%s)}

# Waits until a program is gone. A signal interrupts `wait`, and the program still has to send what
# it has queued.
await() {
  local status=0
  while kill -0 "$1" 2>/dev/null; do
    status=0
    wait "$1" || status=$?
  done
  return "$status"
}

# Opens a program again after a crash, which the page causes on purpose. 0 is a normal end.
keep_open() {
  local child='' closing=''
  trap 'closing=1; [ -z "$child" ] || kill "$child" 2>/dev/null || true' TERM
  trap '' INT
  while [ -z "$closing" ]; do
    "$@" &
    child=$!
    if await "$child"; then return; fi
    [ -n "$closing" ] || sleep 1
  done
}

keep_open "$bin/posthog-supervise" "$bin/kitchen" &
kitchen=$!
keep_open "$bin/server" &
server=$!
trap 'kill "$kitchen" "$server" 2>/dev/null || true' INT TERM
await "$server" || true
kill "$kitchen" 2>/dev/null || true
await "$kitchen" || true
