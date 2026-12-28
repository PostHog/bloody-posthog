#!/usr/bin/env bash
# Runs migrations/to-0.7.0.blood on a program written for 0.6.3, which it installs from GitHub,
# and checks what the rewrite changes and what it leaves as notes.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/app"
cd "$work/app"

cat > package.blood <<'MANIFEST'
Package {
    name: "app"
    entry: "app.main"
    deps: [
        Dep {
            name: "posthog"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.6.3", path: "posthog" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
            allow_ffi: true
        }
    ]
    grants: [
        Grant { via: ["posthog", "http"], caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["posthog", "http", "schedule"], caps: [.Clock] }
        Grant { via: ["posthog", "http", "tls"], caps: [.Fs] }
        Grant { via: ["posthog", "http", "tls.io"], caps: [.Fs, .Net] }
    ]
}
MANIFEST
cat > main.blood <<'PROGRAM'
namespace app

layer Alerts: posthog.Reporter needs { std.sys.Stdio } {
    fn lost(loss: posthog.Loss) {
        for e in loss.events { std.sys.Stdio.eprintln(e.reason) }
    }
    fn warn(message: str) { std.sys.Stdio.eprintln(message) }
}

struct Recorder {}

fn Recorder.capture(r: Recorder, event: str) -> Option<str> { if event.is_empty() { .None } else { .Some(event.clone()) } }

/// Has a `capture` of its own, which the migration must leave alone.
fn record() -> bool {
    let recorder = Recorder {}
    recorder.capture("A").is_some() && !recorder.capture("").is_none()
}

pub fn main() -> u8 {
    provide { posthog.Live } {
        posthog.supervise("t") {
            let client = posthog.Client.new("t")
            defer client.shutdown()
            if client.capture(posthog.Event.new("u", "A")).is_some() { std.sys.Stdio.eprintln("queued") }
            if client.capture_exception("boom", "u").is_none() { std.sys.Stdio.eprintln("refused") }
            if record() { std.sys.Stdio.eprintln("recorded") }
            let id = client.capture(posthog.Event.new("u", "B")) ?? "none"
            std.sys.Stdio.eprintln(id)
            client.flush()
            0
        }
    }
}
PROGRAM

git init -q .
blood pkg lock
blood check
git add -A
git -c user.name=ci -c user.email=ci@localhost -c commit.gpgsign=false commit -qm "0.6.3"
blood rewrite "$root/migrations/to-0.7.0.blood" --apply | tee "$work/notes"

grep -qF 'if client.capture(posthog.Event.new("u", "A")).is_queued() {' main.blood
grep -qF 'if !client.capture_exception("boom", "u").is_queued() {' main.blood
grep -qF 'recorder.capture("A").is_some() && !recorder.capture("").is_none()' main.blood ||
  { echo "the migration changed a capture that is not PostHog's" >&2; exit 1; }
for symbol in posthog.supervise posthog.Reporter posthog.Client.capture posthog.Client.flush; do
  grep -qF "$symbol: " "$work/notes" || { echo "the migration has no note for $symbol" >&2; exit 1; }
done
echo "migrated a 0.6.3 program"
