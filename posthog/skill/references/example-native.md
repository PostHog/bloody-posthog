# A native program

A server or command-line program with analytics, feature flags, caught errors, crash reports, logs and traces, and its tests.

Written by scripts/examples.sh from `example/skill-native`, which CI builds.

## package.blood

```blood
Package {
    name: "app"
    entry: "app.main"
    deps: [
        Dep {
            name: "posthog"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.14.0", path: "posthog" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
        }
        // For stack traces and crash reports. Leave it out, and provide `posthog.Live`, to go without.
        Dep {
            name: "posthog.native"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.14.0", path: "native" }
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
/// A server or command-line program with analytics, feature flags, caught errors, crashes, logs
/// and traces.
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
    // `std.Log.Null` prints nothing: use the program's own log layer in its place.
    provide { posthog.native.Live, std.Log.Null } {
        provide { Redact } {
            // First, because whatever comes before it runs twice.
            posthog.supervise() {
                // One client for the whole program, flushed in the background and shut down at the end.
                let client = posthog.Client.new(
                    logs: posthog.LogsConfig { service_name: "app" },
                    traces: .Some(posthog.TracesConfig {}),
                )
                posthog.run(client) { client =>
                    // A server reads the headers: `posthog.TracingContext.read() { name => request.header(name) }`.
                    let _ = handle_request(client, "user-1", posthog.TracingContext {})
                }
                0
            }
        }
    }
}

/// One request: its span, its log records and the steps of its exceptions, linked to the person
/// and to the trace of the caller. Leave it out, with `logs` and `traces` above, for events alone.
pub fn handle_request(client: posthog.Client, user_id: str, tracing: posthog.TracingContext) -> bool needs { posthog.Services, std.Log } {
    provide { posthog.Traces(client), posthog.Logs(client) } {
        // In a `provide` of its own: next to the two above, Blood refuses it as `provider_cycle`.
        provide { posthog.ExceptionSteps(client) } {
            provide { posthog.LogsFor(distinct_id: user_id.clone(), session_id: tracing.session_id.clone()) } {
                let span = std.Log.span_at(.Info, "", tracing.trace, "POST /checkout", [.Str("otel.kind", "server"), .Str("otel.trace_state", tracing.trace_state)])
                defer span.end()
                std.Log.info("checkout started")
                checkout(client, user_id, 0)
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

test "a request has a span, a log record and an exception with its steps, in one trace" {
    provide { posthog.Test, std.Log.Null } {
        let client = posthog.Client.new(
            project_token: "phc_test",
            logs: posthog.LogsConfig { service_name: "app" },
            traces: .Some(posthog.TracesConfig {}),
        )
        assert !handle_request(client, "user-1", posthog.TracingContext {})
        assert client.shutdown().is_complete()
        let spans = posthog.Test.spans()
        assert spans.len() == 1 && spans[0].name == "POST /checkout" && spans[0].kind == "server"
        let logs = posthog.Test.logs()
        assert logs.len() == 1 && logs[0].body == "checkout started" && logs[0].trace_id == spans[0].trace_id
        let errors = posthog.Test.events_named("$$exception")
        assert errors.len() == 1 && errors[0].distinct_id == "user-1"
        assert errors[0].property("$$trace_id") == .Some(.Str { value: spans[0].trace_id.clone() })
        assert errors[0].property("$$exception_steps").is_some()
    }
}
```
