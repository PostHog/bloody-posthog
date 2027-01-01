#!/usr/bin/env bash
# Runs each file of posthog/skill/migrations/ on a program written for the version before it, which it installs
# from GitHub, and checks what the rewrite changes and what it leaves as notes. The programs provide
# `tls.Unaudited` because `posthog.Live` of these versions does not, which Blood 0.0.27 refuses.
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
        Dep { name: "tls", source: .Blood, caps: [.Fs] }
    ]
    grants: [
        Grant { via: ["posthog", "http"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["posthog", "http", "schedule"], source: .Blood, caps: [.Clock] }
        Grant { via: ["posthog", "http", "tls.io"], source: .Blood, caps: [.Fs, .Net] }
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
    provide { tls.Unaudited, posthog.Live } {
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
blood rewrite "$root/posthog/skill/migrations/to-0.7.0.rules" --apply | tee "$work/notes"

grep -qF 'if client.capture(posthog.Event.new("u", "A")).is_queued() {' main.blood
grep -qF 'if !client.capture_exception("boom", "u").is_queued() {' main.blood
grep -qF 'recorder.capture("A").is_some() && !recorder.capture("").is_none()' main.blood ||
  { echo "the migration changed a capture that is not PostHog's" >&2; exit 1; }
for symbol in posthog.supervise posthog.Reporter posthog.Client.capture posthog.Client.flush; do
  grep -qF "$symbol: " "$work/notes" || { echo "the migration has no note for $symbol" >&2; exit 1; }
done
echo "migrated a 0.6.3 program"

mkdir "$work/next"
cd "$work/next"
sed -e 's/tag: "v0.6.3"/tag: "v0.8.0"/' -e '/allow_ffi: true/d' "$work/app/package.blood" > package.blood
cat > main.blood <<'PROGRAM'
namespace app

fn token() -> str { "phc_test" }

pub fn main() {
    provide { tls.Unaudited, posthog.Live } {
        let first = posthog.Client.new("phc_test")
        let _ = first.shutdown()
        let second = posthog.Client.new(token(), host: "https://eu.i.posthog.com", flush_at: 20)
        let _ = second.shutdown()
        posthog.run(posthog.Client.new()) { client => let _ = client.pending() }
    }
}
PROGRAM

git init -q .
blood pkg lock
blood check
git add -A
git -c user.name=ci -c user.email=ci@localhost -c commit.gpgsign=false commit -qm "0.8.0"
blood rewrite "$root/posthog/skill/migrations/to-0.9.0.rules" --apply | tee "$work/notes"

grep -qF 'let first = posthog.Client.new(project_token: "phc_test")' main.blood
grep -qF 'posthog.run(posthog.Client.new()) {' main.blood
# A call with settings is left for a person, with a note where it is.
grep -qF 'let second = posthog.Client.new(token(), host: "https://eu.i.posthog.com", flush_at: 20)' main.blood
grep -qF 'main.blood:9:' "$work/notes" || { echo "the migration has no note for the call with settings" >&2; exit 1; }
echo "migrated a 0.8.0 program"

mkdir "$work/logs"
cd "$work/logs"
sed -e 's/tag: "v0.6.3"/tag: "v0.10.0"/' -e '/allow_ffi: true/d' "$work/app/package.blood" > package.blood
cat > main.blood <<'PROGRAM'
namespace app

layer Redact: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> { .Some(event.without("email")) }
}

fn serve(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Log(client) } {
        provide { posthog.Logs(client) } { std.Log.info("started") }
    }
    client.capture_log(posthog.LogRecord.new("served"))
    client.logger(distinct_id: "u").info("served")
}

pub fn main() {
    provide { tls.Unaudited, posthog.Live, std.Log.Null } {
        provide { Redact, posthog.StackTrace.None } {
            let logs = posthog.LogsConfig { min_level: .Debug }
            let client = posthog.Client.new(project_token: "phc_test", logs: logs)
            serve(client)
            let _ = client.shutdown()
        }
    }
}
PROGRAM

git init -q .
blood pkg lock
blood check
git add -A
git -c user.name=ci -c user.email=ci@localhost -c commit.gpgsign=false commit -qm "0.10.0"
blood rewrite "$root/posthog/skill/migrations/to-0.10.0.rules" --apply | tee "$work/notes"
grep -qF 'posthog.StackTrace.None: ' "$work/notes" || { echo "the migration has no note for the services" >&2; exit 1; }
blood rewrite "$root/posthog/skill/migrations/to-0.11.0.rules" --apply | tee "$work/notes"

grep -qF 'provide { posthog.LogExceptions(client) } {' main.blood
grep -qF 'provide { posthog.Logs(client) } {' main.blood ||
  { echo "the migration changed the Logs layer" >&2; exit 1; }
for symbol in posthog.BeforeSend posthog.LogsConfig posthog.Client.capture_log posthog.Client.logger; do
  grep -qF "$symbol: " "$work/notes" || { echo "the migration has no note for $symbol" >&2; exit 1; }
done
echo "migrated a 0.10.0 program"

mkdir "$work/traces"
cd "$work/traces"
sed -e 's/tag: "v0.6.3"/tag: "v0.12.0"/' -e '/allow_ffi: true/d' "$work/app/package.blood" > package.blood
cat > main.blood <<'PROGRAM'
namespace app

layer Redact: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> { .Some(event.without("email")) }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> { .Some(log.without("email")) }
}

fn is_outage(reason: posthog.LossReason) -> bool { reason is .ShutdownOutage }

pub fn main() {
    provide { tls.Unaudited, posthog.Live } {
        provide { Redact } {
            let client = posthog.Client.new(project_token: "phc_test")
            let report = client.shutdown()
            if report.stopped is .Some(reason) { let _ = is_outage(reason) }
        }
    }
}
PROGRAM

git init -q .
blood pkg lock
blood check
git add -A
git -c user.name=ci -c user.email=ci@localhost -c commit.gpgsign=false commit -qm "0.12.0"
blood rewrite "$root/posthog/skill/migrations/to-0.13.0.rules" --apply | tee "$work/notes"
for symbol in posthog.BeforeSend posthog.LossReason; do
  grep -qF "$symbol: " "$work/notes" || { echo "the migration has no note for $symbol" >&2; exit 1; }
done
echo "migrated a 0.12.0 program"

mkdir "$work/spans"
cd "$work/spans"
# Blood 0.0.29 and later refuse 0.14.0, which has no case for `otel.AttrValue.AnyArray`.
export BLOOD_TOOLCHAIN=0.0.28 BLOOD_TOOLCHAIN_AUTO=1
sed -e 's/tag: "v0.6.3"/tag: "v0.14.0"/' -e '/allow_ffi: true/d' -e '/name: "tls"/s/.*/        Dep { name: "otel", source: .Blood, caps: [.Clock, .Env, .Random] }/' \
  -e 's/^    grants: \[/&\n        Grant { via: ["posthog", "tls"], source: .Blood, caps: [.Fs] }/' "$work/app/package.blood" |
  awk '{ gsub(/\\n/, "\n"); print }' > package.blood
cat > main.blood <<'PROGRAM'
namespace app

fn charge(client: posthog.Client) needs { posthog.Services } fails { std.os.Errno } {
    let tracer = otel.Tracer.new(otel.TracerConfig {})?
    if tracer.start_now("charge", .Client).finish_now() is .Some(done) { let _ = client.capture_span(done) }
}

fn is_cancelled(reason: posthog.LossReason) -> bool { reason is .ShutdownCancelled }

fn serve(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Traces(client), posthog.Logs(client) } {
        provide { posthog.LogExceptions(client) } {
            provide { posthog.ExceptionSteps(client) } {
                provide { posthog.LogsFor(posthog.LogContext { distinct_id: "user-1" }) } { std.Log.info("started") }
            }
        }
    }
}

pub fn main() fails { std.os.Errno } {
    provide { posthog.Live } {
        provide { posthog.OsInfo.None } {
            let client = posthog.Client.new(project_token: "phc_test")
            defer client.shutdown()
            charge(client)?
            provide { std.Log.Null } { serve(client) }
            if client.flush().stopped is .Some(reason) { let _ = is_cancelled(reason) }
        }
    }
}
PROGRAM

git init -q .
blood pkg lock
blood check
git add -A
git -c user.name=ci -c user.email=ci@localhost -c commit.gpgsign=false commit -qm "0.14.0"
blood rewrite "$root/posthog/skill/migrations/to-0.15.0.rules" --apply | tee "$work/notes"
for symbol in posthog.Client.capture_span posthog.OsInfo.None posthog.LossReason posthog.Logs posthog.Traces posthog.LogExceptions posthog.ExceptionSteps posthog.LogsFor posthog.LogContext; do
  grep -qF "$symbol: " "$work/notes" || { echo "the migration has no note for $symbol" >&2; exit 1; }
done
echo "migrated a 0.14.0 program"
