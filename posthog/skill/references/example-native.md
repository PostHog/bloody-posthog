# A native program

A server or command-line program with analytics, feature flags, caught errors and crash reports, and its tests.

Written by scripts/examples.sh from `example/skill-native`, which CI builds.

## package.blood

```blood
Package {
    name: "app"
    entry: "app.main"
    deps: [
        Dep {
            name: "posthog"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.13.0", path: "posthog" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
        }
        // For stack traces and crash reports. Leave it out, and provide `posthog.Live`, to go without.
        Dep {
            name: "posthog.native"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.13.0", path: "native" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
            allow_ffi: true
        }
    ]
    grants: [
        Grant { via: ["posthog", "http"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["posthog", "http", "schedule"], source: .Blood, caps: [.Clock] }
        Grant { via: ["posthog", "http", "tls"], source: .Blood, caps: [.Fs] }
        Grant { via: ["posthog", "http", "tls.io"], source: .Blood, caps: [.Fs, .Net] }
        Grant { via: ["posthog", "otel"], source: .Blood, caps: [.Clock, .Env, .Random] }
    ]
}
```

## main.blood

```blood
/// A server or command-line program with analytics, feature flags, caught errors and crashes.
namespace app

@derive(Copy, Show)
pub enum PayError { Declined { code: u32 } }

/// Drops internal events and removes a sensitive property from the rest.
layer Redact: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> {
        if event.name() == "Internal" { return .None }
        .Some(event.without("email"))
    }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> { .Some(log.without("email")) }
    fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> { .Some(span.without("email")) }
}

pub fn main() -> u8 {
    provide { posthog.native.Live } {
        provide { Redact } {
            // First, because whatever comes before it runs twice.
            posthog.supervise() {
                // One client for the whole program, flushed in the background and shut down at the end.
                posthog.run(posthog.Client.new()) { client =>
                    let _ = checkout(client, "user-1", 0)
                }
                0
            }
        }
    }
}

/// Returns whether the person got the new checkout.
pub fn checkout(client: posthog.Client, user_id: str, amount: u64) -> bool needs { posthog.Services } {
    let flags = client.evaluate_flags(posthog.FlagContext.new(user_id).with_person_property("plan", "pro"))
    let is_new = flags.is_enabled("new-checkout")
    try { pay(amount)? } catch {
        e => {
            let _ = client.capture_exception(e, user_id)
            return is_new
        },
    }
    let _ = client.capture(posthog.Event.new(user_id, "Checked Out").with("amount", amount).with_flags(flags.only_accessed()))
    is_new
}

fn pay(amount: u64) fails { PayError } {
    if amount == 0 { fail .Declined { code: 51 } }
}
```

## main_tests.blood

```blood
namespace app

test "a person with the flag gets the new checkout, and the event says so" {
    provide { posthog.Test } {
        posthog.Test.set_flag("new-checkout", true)
        let client = posthog.Client.new(project_token: "phc_test")
        assert checkout(client, "user-1", 5)
        assert client.shutdown().is_complete()
        assert posthog.Test.flag_requests() == 1
        let events = posthog.Test.events_named("Checked Out")
        assert events.len() == 1 && events[0].distinct_id == "user-1"
        assert events[0].property("amount") == .Some(std.json.Value.from_u64(5))
        assert events[0].property("$$feature/new-checkout") == .Some(.Bool { value: true })
    }
}

test "a declined payment is captured as an error, and no checkout" {
    provide { posthog.Test } {
        let client = posthog.Client.new(project_token: "phc_test")
        assert !checkout(client, "user-1", 0)
        let _ = client.shutdown()
        assert posthog.Test.events_named("Checked Out").is_empty()
        assert posthog.Test.events_named("$$exception").len() == 1
    }
}

test "without PostHog the old checkout is used and nothing fails" {
    provide { posthog.Test } {
        posthog.Test.set_flag("new-checkout", true)
        posthog.Test.respond_with(503)
        let client = posthog.Client.new(project_token: "phc_test", request_capture_max_retries: 0)
        assert !checkout(client, "user-1", 5)
        let report = client.shutdown()
        assert report.sent == 0 && report.lost == 2
        assert posthog.Test.lost()[0].reason == .Http { status: 503 }
    }
}
```
