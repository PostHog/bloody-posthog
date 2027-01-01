# bloody-posthog

> 🎄 A Christmas proof of concept. It is not production ready.

A PostHog SDK for [Blood](https://github.com/anomalyco/blood). It captures analytics events through capture v1 (`POST /i/v1/analytics/events`), evaluates feature flags (`POST /flags/?v=4`) reports errors and crashes to error tracking, and sends logs (`POST /i/v1/logs`) and the spans of distributed tracing (`POST /i/v1/traces`). It has no local flag evaluation or AI capture.

## Coding agents

[`posthog/skill`](posthog/skill/SKILL.md) teaches a coding agent to use this SDK: analytics, feature flags, error tracking, logs and traces on every platform, with their limits. It is part of the `posthog` package, so an installed package has the skill of its own version. Once the SDK is [installed](#install), copy it to where your agent reads skills:

```sh
mkdir -p .claude/skills/posthog && cp -R "$(blood pkg info posthog | sed -n 's/^ *cached: //p')/skill/." .claude/skills/posthog && chmod -R u+w .claude/skills/posthog
```

Before that, an agent can read [`SKILL.md`](posthog/skill/SKILL.md) here and follow its "Install". The skill has:

- a script that checks the install, `scripts/check-install.sh`, which prints the lines that a `package.blood` is missing;
- [`references/api.txt`](posthog/skill/references/api.txt), with every public signature and the functions of the JavaScript loaders;
- [`references/upgrading.md`](posthog/skill/references/upgrading.md) and the `migrations` folder, with the rule files that `blood rewrite` runs to move a program to a newer version;
- [a whole program](posthog/skill/references/example-native.md) that CI builds and tests.
- [the Bloody Mary Bar](example), a demo with everything in the SDK: two servers, a command line and a web page.

## Install

Blood installs packages from Git. Add the SDK to `package.blood`, then run `blood pkg lock`:

```blood
Package {
    name: "app"
    entry: "app.main"
    deps: [
        Dep {
            name: "posthog"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.15.0", path: "posthog" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
        }
    ]
    grants: [
        Grant { via: ["posthog", "http"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["posthog", "http", "schedule"], source: .Blood, caps: [.Clock] }
        Grant { via: ["posthog", "http", "tls"], source: .Blood, caps: [.Fs] }
        Grant { via: ["posthog", "http", "tls.io"], source: .Blood, caps: [.Fs, .Net] }
    ]
}
```

The capabilities are what sending over HTTPS needs, and Blood asks you to approve them. In a workspace, `grants` go in `workspace.blood`. A program that depends on `http` itself names it in `via` instead: `["http", "schedule"]`, `["http", "tls"]` and `["http", "tls.io"]`. One that depends on `tls` itself has no grant for it. The SDK needs Blood 0.0.27 or later, and `posthog.otel` needs 0.0.29 or later. Blood 0.0.29 and later need SDK 0.15 or later: with an older SDK, use Blood 0.0.28. The code in this repository is tested with Blood 0.0.30.

`posthog.Live` and `posthog.native.Live` use `tls.Unaudited`, the TLS that is written in Blood. Its authors say that it is not audited and not for production.

Blood prints the grants too, without changing a file:

```sh
blood pkg add https://github.com/PostHog/bloody-posthog.git --tag v0.15.0 --path posthog --caps=.Clock,.Env,.Fs,.Net,.Process,.Random,.Scheduler,.Stdio --dry-run
```

`posthog/skill/scripts/check-install.sh` reads a `package.blood` and prints the lines it is missing.

Stack traces and crash reports call into the operating system, so they are in a package of their own: see [Stack traces and crashes](#stack-traces-and-crashes).

## Use

```blood
namespace app

pub fn main() {
    provide { posthog.Live } {
        posthog.run(posthog.Client.new()) { client =>
            let _ = client.capture(
                posthog.Event.new("user-1", "Signed Up").with("plan", "pro").with("seats", 3u64)
            )
        }
    }
}
```

- `Client.new()` takes the project token from `POSTHOG_PROJECT_TOKEN` and the host from `POSTHOG_HOST`. What you pass in code wins: `Client.new(project_token: token, host: "https://eu.i.posthog.com")`.
- `run` sends the queue from another task while its block runs, and shuts the client down when the block ends. `capture` then never waits for the network.
- `capture` queues the event and says what became of it: `.Queued { uuid }`, `.Disabled`, `.Dropped` by `BeforeSend`, or `.Refused { reason }`. It never fails.
- Functions that capture declare `needs { posthog.Services }`. `posthog.Live` gives `main` the network, clock and other machine access the SDK uses; Blood requires that line.

### Check that it works

Run the program with `POSTHOG_DEBUG=1`. Every request and its answer is written to stderr:

```
posthog: debug: client ready: host=https://us.i.posthog.com runtime=server flush_at=100 lib=posthog-blood/X.Y.Z
posthog: debug: queued "Signed Up" as 0199c3e8-4c7b-7e2e-9f21-2b6d5a1c9e00
posthog: debug: POST https://us.i.posthog.com/i/v1/analytics/events: 200 for 1 event(s), attempt 1
posthog: debug: automatic flush: 1 event(s) sent, 0 lost, 0 still queued
```

A line without `debug:` is something that went wrong, with what to change:

```
posthog: 1 event(s) lost, the request failed (http_401) for /i/v1/analytics/events: the project token is wrong, or belongs to the other region: check `host`
```

`debug: true` in the config does the same as the variable.

In code, `flush` and `shutdown` return a `FlushReport` with the events that PostHog accepted (`sent`), those that are lost, and those still queued:

```blood
let report = client.flush()
assert report.is_complete() && report.sent == 1
```

### Without `run`

`run` is `with_background_flush` and `shutdown` together. A program that needs them apart, for example to create the client in one place and use it in another, writes:

```blood
let client = posthog.Client.new(project_token: token)
defer client.shutdown()
let _ = client.capture(posthog.Event.new("user-1", "Signed Up"))
```

`flush` sends the queue and waits for the result. `shutdown` does the same within `shutdown_timeout_ms` and releases the client. The compiler refuses a program that can skip `shutdown`.

Without a background flush, the capture that fills the queue to `flush_at` sends it before returning. During an outage that takes until the retries of one batch run out: about a minute with the default settings when requests time out, and up to two and a half when PostHog also asks for long waits with `Retry-After`. The flush then stops. That batch is lost, and the other events stay queued. Captures do not try again for 30 seconds, or for the time in `Retry-After` if that is shorter. `flush` always tries.

To keep captures off the network, use `run`, or run your program inside `with_background_flush`, which also flushes every `flush_interval_ms`:

```blood
client.with_background_flush() {
    run_server(client)
}
```

It ends with a last flush, unless an outage stopped one just before, and cancels it after `shutdown_timeout_ms`. Events that were not sent stay queued for `shutdown`.

### Stopping a server

Ctrl-C, `docker stop` and Kubernetes end a program with a signal. Unless the program handles it, it ends at once and loses what is queued. Open the signals **before** `run`:

```blood
pub fn main() fails { std.sys.IoError } {
    provide { posthog.Live } {
        let signals = std.sys.Signals.open([.Int, .Term])?
        defer signals.close() ?? ()
        posthog.run(posthog.Client.new()) { client =>
            let _ = client.capture(posthog.Event.new("user-1", "Server Started"))
            let _ = std.sys.Signals.wait(signals, .None)?
        }
    }
}
```

- `run` starts a task that sends in the background. On Linux, a thread that is older than `Signals.open` does not know of it, and the signal still ends the program. On macOS the order does not matter, so **this shows only on Linux**.
- The same goes for `with_background_flush` and for other tasks that your program starts.
- With [`supervise`](#stack-traces-and-crashes), open them inside its block.
- A server of Blood's `http` package takes them as `http.serve_on_signals(listener, signals, ..)`.
- The program has to be given the time: `shutdown` takes up to `shutdown_timeout_ms`, 30 seconds by default, and `docker stop` kills after 10.

### Events

| Method | Sets |
| --- | --- |
| `with(key, value)` | a property, from any `std.Json` value |
| `with_person_property(key, value)` | a person property (`$set`) |
| `with_person_property_once(key, value)` | a person property the person does not have yet (`$set_once`) |
| `with_group(type, key)` | a group |
| `with_option(key, value)` | a capture option, such as `process_person_profile` |
| `with_timestamp`, `with_uuid`, `with_geoip_disabled` | the event's own time, uuid or GeoIP setting |

Timestamps are always sent in UTC.

To update a person or a group, or to link two ids of one person, capture one of these:

```blood
let _ = client.capture(posthog.Event.identify("user-1").with_person_property("plan", "pro"))
let _ = client.capture(posthog.Event.alias("user-1", "anonymous-7"))
let _ = client.capture(posthog.Event.group_identify("company", "acme").with_group_property("tier", "team"))
```

An event with a blank distinct id is sent under a generated id, without a person profile. `$identify`, `$create_alias`, `$merge_dangerously`, `$groupidentify`, `$set` and `$set_once` turn person processing on unless you set `process_person_profile` to `false`.

Write `$$` for a dollar sign in a Blood string: `"$$session_id"`.

### Config

Every setting has a name and is optional. Without a `project_token` in the code, the client reads `POSTHOG_PROJECT_TOKEN`. Without one there either, or with a personal API key (`phx_`), it sends nothing.

```blood
let client = posthog.Client.new(project_token: token, host: "https://eu.i.posthog.com", flush_at: 20)
```

`posthog.Client.new(flush_at: 20)` changes a setting and still takes the token from the environment.

| Field | Default | |
| --- | --- | --- |
| `project_token` | `POSTHOG_PROJECT_TOKEN` | the project's `phc_...` token |
| `host` | `POSTHOG_HOST`, or `https://us.i.posthog.com` | for EU projects, `https://eu.i.posthog.com` |
| `flush_at` | 100 | |
| `flush_interval_ms` | 5000 | only inside `with_background_flush` |
| `max_batch_size` | 100 | a request also stays under 5 MiB, unless one event is larger |
| `max_queue_size` | 10000 | new events are dropped beyond it, so that an event that `capture` returned as `.Queued` never makes room for another |
| `request_capture_max_retries` | 3 | at most 10 |
| `request_capture_timeout_ms` | 15000 | `0` for none, see below |
| `shutdown_timeout_ms` | 30000 | for `shutdown`, and again for the end of `with_background_flush` |
| `request_flags_max_retries` | 1 | at most 10 |
| `request_flags_timeout_ms` | 3000 | for each attempt |
| `compression` | `.Gzip` | or `.None`, for events and logs |
| `disable_geoip` | `true` | |
| `defaults` | none | see [Default properties](#default-properties) |
| `logs` | none | see [Logs](#logs) |
| `traces` | none | `.Some(posthog.TracesConfig {})` turns on [Traces](#traces) |
| `log_exceptions` | `true` | whether [`posthog.Request`](#one-layer-for-each-request) makes exceptions and steps of `std.Log` |
| `disabled` | `false` | sends nothing. For tests, see [Tests](#tests) |
| `debug` | `false` | writes every request and its answer to stderr, as `POSTHOG_DEBUG=1` does |
| `runtime` | none | `.Some(.Client)` for a program on a person's own device, instead of `POSTHOG_RUNTIME` |

An HTTP client of your own might wait for another task that calls `flush` on the same `Client`. To keep the two tasks from waiting for each other forever, the second `flush` stops waiting if the send makes no progress for the request timeout plus a second. With `request_capture_timeout_ms: 0`, that wait is about 16 seconds. The second flush then reports `stopped: .Some(.SendInProgress)`, also if the request is just slow. The request keeps running, and what is queued stays queued: flush again later to send it.

`POSTHOG_RELEASE_ID`, when set, is sent as `$release_id`.

PostHog can limit a flag to servers or to clients. The SDK asks for server flags, or for client flags in a browser. For a program that runs on a person's own device, such as a desktop app, set `runtime: .Some(.Client)`, or `POSTHOG_RUNTIME=client` in its environment.

### Feature flags

Evaluate the flags once for a person, then read them as often as you like:

```blood
let flags = client.evaluate_flags(posthog.FlagContext.new("user-1").with_person_property("plan", "pro"))
if flags.is_enabled("new-checkout") {
    // ...
}
match flags.get_flag("button-color") {
    .Some(.Variant { key }) => use_color(key),
    .Some(.Bool { .. }) | .None => use_color("default"),
}
let _ = client.capture(posthog.Event.new("user-1", "Checked Out").with_flags(flags))
```

- `evaluate_flags` sends one request and waits for it. It never fails: if the request does, every flag reads as missing, and `flags.error()` says why, as `.Some(.Timeout)` or `.Some(.Api { status: 401 })`.
- `get_flag` gives the value, or `None` for a flag that was not evaluated. `get_flag_payload` gives the payload as a `std.json.Value`.
- You can evaluate flags before `client.with_background_flush` and read them inside it. With `posthog.run`, evaluate inside the block: `run` takes ownership of the client that the flags borrow. For flags that you need earlier, see below.
- `with_flags` puts the values on an event as `$feature/<key>`. To attach fewer, pass `flags.only(["new-checkout"])` or `flags.only_accessed()`.

`is_enabled` and `get_flag` never wait for the network. They queue a `$feature_flag_called` event, once per person, flag and value. When an experiment assigned the value they also queue `$experiment_exposure`. Without `with_background_flush`, a full queue is sent by the next `capture` or `evaluate_flags`. For a read that should not count, pass `send_feature_flag_events: false`:

```blood
flags.is_enabled("new-checkout", send_feature_flag_events: false)
```

To bring flags into `run`, keep them in a struct or return them from a function, detach them from the client and attach them again where you read them. Neither sends a request, and the same client does not report a read from before `detach` a second time:

```blood
let client = posthog.Client.new()
let kept = client.evaluate_flags(posthog.FlagContext.new("user-1")).detach()
posthog.run(move client) { client =>
    let flags = client.attach_flags(kept)
    if flags.is_enabled("new-checkout") { new_checkout() }
}
```

Attach them to a client of the same project. On another project's client the flags keep their values, but reads send no events.

`is_enabled` is `false` for a flag without a value: a wrong key, a failed request, a used-up quota. For a flag that should stay on then, give the read a default. A flag that PostHog evaluated keeps its own answer, also when that is off:

```blood
flags.is_enabled("payments", default_value: true)
```

| `FlagContext` method | Sets |
| --- | --- |
| `with_person_property(key, value)` | a person property to evaluate with, which is not stored |
| `with_group(type, key)` | a group, for flags that target groups |
| `with_group_property(type, key, value)` | a group property to evaluate with, which is not stored |
| `with_flag_keys(keys)` | the only flags to evaluate |
| `with_device_id(id)` | the device, for flags that assign by device |
| `with_geoip_disabled(disabled)` | whether to look up the location, instead of `disable_geoip` |

### Errors

Blood has no exceptions. A function fails with a value, which you capture where you catch it:

```blood
try {
    pay(cart)?
} catch {
    e => {
        let _ = client.capture_exception(e, "user-1")
    },
}
```

The error needs `Show`: `@derive(Show)` gives its name and fields. Without the distinct id, the event has no person. With `posthog.Live` the error has its type and message. For a stack trace, see [Stack traces and crashes](#stack-traces-and-crashes).

For more context, build the event yourself:

```blood
let _ = client.capture(posthog.Event.exception(e).with_distinct_id("user-1").with("cart_size", 3u64))
```

It takes every event method, and `with_exception_level`, `with_exception_type` and `with_fingerprint`, which groups it with others of the same fingerprint.

### Logs

PostHog's [Logs](https://posthog.com/docs/logs) show what your program did: requests, retries, timeouts. Make a logger for the person a request is about:

```blood
let logger = client.logger(distinct_id: "user-1")
logger.info("checkout started", [.Uint("items", 3)])
logger.error("payment failed", [.Str("order", "o-7"), .Str("code", "card_declined")])
```

It has `trace`, `debug`, `info`, `warn`, `error` and `fatal`. Each returns a `posthog.LogCaptured`, as `capture_log` does: `.Queued`, or why the record is not sent (`.Disabled`, `.Blank`, `.Dropped` by `BeforeSend`, `.RateLimited`). `client.logger()` is for records about nobody, and `session_id` links records to the session replay of that browser session. For everything else a record can carry, use `capture_log`:

```blood
client.capture_log(
    posthog.LogRecord.new("payment failed")
        .with_level(.Error)
        .with("amount", 4999u64)
        .with_distinct_id("user-1")
        .with_flags(flags.only_accessed())
)
```

| Method | Sets |
| --- | --- |
| `with(key, value)`, `with_fields(fields)` | attributes, from any `std.Json` value or from the fields of `std.Log` |
| `with_float(key, value)` | a number that may be NaN or infinite, which arrives as text |
| `with_level(level)` | the level, which is `.Info` without it |
| `with_distinct_id(id)`, `with_session_id(id)` | the person and the session, as `posthogDistinctId` and `sessionId` |
| `with_flags(flags)` | the keys of the flags that are on, as `feature_flags` |
| `with_trace(span)`, or `with_trace_id`, `with_span_id`, `with_trace_flags` | the trace, for example from a request: see [Tracing headers](#tracing-headers) |

To send what your program already logs with `std.Log`, provide the `posthog.Request` layer in a function that takes the client. Every record still reaches the log underneath:

```blood
pub fn main() {
    provide { posthog.Live, std.Log.Null } {
        let logs = posthog.LogsConfig { service_name: "checkout", service_version: "1.4.0", environment: "production" }
        posthog.run(posthog.Client.new(logs: logs)) { client => run_app(client) }
    }
}

fn run_app(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, .{}) } {
        std.Log.info("checkout started", [.Uint("items", 3)])
    }
}
```

`.{}` is a request about nobody. On a server, provide the layer [once for each request](#one-layer-for-each-request), with the person that it is about. The same layer makes an exception of each `std.Log.error`, unless the config says `log_exceptions: false`. It sends `info` and above, and a record's target as `log_target`. A record inside a `std.Log` span has the trace of that span. A task that the request forks is in its first open span. To carry another span into forked tasks, provide `posthog.LogSpan` inside `posthog.Request`, around the forks:

```blood
fn checkout_tasks() needs { std.Log, std.tasks.Tasks } {
    let span = std.Log.span("checkout")
    defer span.end()
    provide { posthog.LogSpan(span.context()) } {
        scope {
            let task = fork { std.Log.info("cart loaded") }
            std.tasks.Task.join_ok(move task)
        }
    }
}
```

The tasks share the span's trace and span ids. A span opened inside takes precedence until it ends, and an explicit context always wins. `std.Log.with_span` alone only sets the span for the current task.

Set the `service_name`, by which PostHog groups logs. Without it the name is `OTEL_SERVICE_NAME` from the environment, and `unknown_service` without that, with a warning. `logs` in the config takes these fields:

| Field | Default | |
| --- | --- | --- |
| `service_name` | `OTEL_SERVICE_NAME`, then `unknown_service` | |
| `service_version`, `environment` | none | |
| `resource_attributes` | none | more about the program: `posthog.LogAttributes.new().with("region", "eu")` |
| `layer_enabled` | `true` | whether the `posthog.Request` layer sends the records of `std.Log`. A logger and `capture_log` send without it |
| `layer_min_level` | `.Info` | the least severe record that the `posthog.Request` layer sends. A logger and `capture_log` send every level |
| `flush_at` | 100 | |
| `flush_interval_ms` | 3000 | only inside `run` and `with_background_flush` |
| `max_batch_size` | 100 | a request also stays under 1 MiB, unless one record is larger |
| `max_queue_size` | 10000 | the oldest records are dropped beyond it, because each record stands alone and the newest say what is happening now |
| `rate_limit`, `rate_window_ms` | 10000 in 10000 ms | more records are dropped until the window ends. `0` is no limit |

To send what your program prints to stdout and stderr too, provide the `posthog.LogsStdio` layer around the code that prints. Everything is still printed:

```blood
fn run_printing_app(client: posthog.Client) needs { posthog.Services, std.sys.Stdio } {
    provide { posthog.LogsStdio(client, .{}) } {
        std.sys.Stdio.eprintln("cache is cold")
    }
}
```

Each line that is not blank is a record of level `.Info`, with `stdout` or `stderr` as the attribute `log.iostream`. A line is sent once it ends, or at `shutdown`, and one over 64 KiB becomes several records. `.{ stdout: .None, stderr: .Some(.Warn) }` leaves stdout out and gives stderr a level of its own. Leave stdout out when the program's output is data. Printed lines have no person and no trace, so prefer `std.Log` or a logger for what you write yourself. `before_send_log` sees them like other records.

What your own log prints, for example `log.Stderr`, does not arrive twice when `posthog.Request` sends its records already. Only a log that prints from a task of its own has to be outside `posthog.LogsStdio`.

**Not captured:** what does not go through `std.sys.Stdio` inside the layer: child processes that write to the same streams, C code, `dbg`, and the message of a trap. For those, use a collector outside the program. The spans of `std.Log` are not logs: see [Traces](#traces).

**NaN and infinite numbers:** Use `with_float` on a record or on `LogAttributes`, or a `.Float` field with a logger or `std.Log`. Finite values stay numbers. The others arrive as the text `NaN`, `Infinity` or `-Infinity`. Inside a list or struct, use `posthog.log_float` for each number that may not be finite:

```blood
let samples = [0.5f64, std.f64.NAN, std.f64.INFINITY]
client.capture_log(posthog.LogRecord.new("sampled").with("values", [posthog.log_float(x) for x in samples]))
```

Without this conversion, Blood's JSON turns non-finite numbers into `null`. `with` sends `[Unserializable]` for a non-finite float passed directly and leaves it out inside a list or struct.

Logs have a queue and requests of their own (`POST /i/v1/logs`), so a problem with one does not hold up events. `flush` and `shutdown` send both, and `report.logs` has the counts. When PostHog cannot be reached the records stay queued, and automatic flushes try again after 30 seconds. `shutdown` gives up what is left. It keeps a quarter of its timeout for logs and spans when events take long to fail. Losses are one line on stderr, without the text of a record. To handle them in code, see [Lost events and failed flag requests](#lost-events-and-failed-flag-requests). A wrong token is not among them: PostHog accepts logs for tokens it does not know, and drops them, so check once that your records are in PostHog. The queue is in memory, so a program that traps or is killed loses it. Without `run` or `with_background_flush`, the record that reaches `flush_at` waits for the network, and those of the `posthog.Request` layer wait for `flush` or `shutdown`.

`client.log_counts()` has the counts since the client was made: `sent`, `queued`, and `lost`, which includes the records that a full queue or the rate limit dropped.

**Log text and attributes can hold secrets.** Remove them in `before_send_log` of a [`BeforeSend`](#change-or-drop-events) layer. To remove values by name everywhere, `posthog.Redact` is enough. A layer of your own has all three operations, so one that redacts events has to say what it does with logs and spans:

```blood
layer RedactLogs: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> { .Some(event) }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> {
        if log.body().contains("password") { return .None }
        .Some(log.without("email"))
    }
    fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> { .Some(span) }
}
```

### Traces

[Distributed tracing](https://posthog.com/docs/distributed-tracing) shows how long each step of a request took, across functions and services. Turn it on with `traces` in the config, and provide the `posthog.Request` layer. It sends the spans that your program makes with `std.Log`:

```blood
pub fn main() {
    provide { posthog.Live, std.Log.Null } {
        let logs = posthog.LogsConfig { service_name: "checkout", environment: "production" }
        posthog.run(posthog.Client.new(logs: logs, traces: .Some(posthog.TracesConfig {}))) { client => run_app(client) }
    }
}

fn run_app(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, .{}) } {
        std.Log.with_span("GET /orders/:id", [.Str("otel.kind", "server"), .Str("order", "o-7")]) {
            std.Log.with_span("db.query") { std.Log.info("loaded") }
        }
    }
}
```

A span inside another one is its child, and one whose block fails has the status `error`. Its fields are attributes, except that `otel.kind` sets the kind: `server`, `client`, `producer`, `consumer` or `internal`, and `otel.trace_state` the [`tracestate` of the caller](#tracing-headers). Keep the name constant and put what varies in a field, because PostHog groups spans by name. The log records inside a span have its ids. With a person or a session, as in `posthog.Request(client, distinct_id: user_id.clone())`, the spans are linked to them too.

A task that the request forks is inside its first open span, and `posthog.LogSpan` names another one. `std.Log.span_at` opens a span inside the one whose `context()` you pass. The same function continues the trace of another service, with the `trace` that `posthog.TracingContext.read` finds in its request: see [Tracing headers](#tracing-headers).

While a span is open, the client adds what `std.Log` has no word for: events, and what went wrong. Each is about the open span of the task, or about the one whose `context()` you pass last, and returns whether there was one:

```blood
fn charge(client: posthog.Client) needs { posthog.Services, std.Log } {
    std.Log.with_span("charge", [.Str("otel.kind", "client")]) {
        let _ = client.add_span_event("retry", [.Uint("attempt", 2)])
        let _ = client.set_span_error("insufficient funds")
    }
}
```

For work that is over, with times of your own, describe the span yourself:

```blood
fn report_import(client: posthog.Client, began: std.time.Timestamp, ended: std.time.Timestamp) needs { posthog.Services } {
    let _ = client.capture_span(posthog.SpanRecord.new("import", began, ended).with_kind(.Consumer).with("rows", 3u64))
}
```

It is inside the open span of the task, or inside the one that `with_parent` names. A span that others need as their parent before it ends gets its ids from `posthog.new_span_context()`, with `with_context`.

A program that makes spans with Blood's `otel` package passes each one through the `posthog.otel` package. Add it next to `posthog` in `deps`:

```blood
Dep {
    name: "posthog.otel"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.15.0", path: "otel" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
}
```

```blood
fn charge_with_otel(client: posthog.Client) needs { posthog.Services } fails { std.os.Errno } {
    let tracer = otel.Tracer.new(otel.TracerConfig {})?
    let span = tracer.start_now("charge", .Client)
    span.set_str("provider", "stripe")
    if span.finish_now() is .Some(done) { let _ = client.capture_span(posthog.otel.record(done)) }
}
```

`traces` takes these fields. A number that is 0 becomes the default:

| Field | Default | |
| --- | --- | --- |
| `service_name`, `service_version`, `environment` | those of `logs` | |
| `resource_attributes` | none | those of `logs` are added |
| `flush_interval_ms` | 5000 | only inside `run` and `with_background_flush` |
| `max_export_batch_size` | 512 | the most spans in a request, and how many trigger a send |
| `max_queue_size` | 2048 | new spans are dropped beyond it, because the spans before them may be their parents |
| `max_live_spans` | 10000 | open at the same time. More are not sent |
| `max_span_age_ms` | 3600000 | the age from which an open span makes room for a new one at that limit |
| `max_attributes_per_span`, `max_events_per_span` | 128 | the first ones are kept |
| `max_attribute_value_length` | 8192 | in bytes. The rest of a text is cut off |

Spans have a queue and requests of their own. `report.spans` and `client.span_counts()` have their counts. A batch whose attempts all fail is lost, and automatic flushes then wait 30 seconds. Ending a `std.Log` span never waits for the network, so without `run` or `with_background_flush` spans wait for `flush` or `shutdown`. As for logs, PostHog accepts spans for tokens it does not know, and drops them: check once that yours arrive.

**Names and attributes of spans can hold secrets.** Remove them in `before_send_span` of a [`BeforeSend`](#change-or-drop-events) layer. It also decides which traces to keep: a decision by `span.trace_id()` keeps the spans of one trace together.

### One layer for each request

`posthog.Request` is the layer that sends what your program does with `std.Log`: its log records, its spans and its errors. On a server, provide it once for each request, in a function that takes the client:

```blood
fn handle_order(client: posthog.Client, tracing: posthog.TracingContext) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, tracing) } {
        std.Log.with_span("GET /orders/:id", [.Str("otel.kind", "server")]) {
            std.Log.info("order loaded", [.Str("order", "o-7")])
            std.Log.error("stock is unknown")
        }
    }
}
```

- The records go to Logs, the spans to distributed tracing when the config has `traces`, and `std.Log.error` also becomes an exception with the `info` and `warn` records before it as steps.
- All of them have the person and the session of the request, and are in the trace of its caller. `tracing` is what [`posthog.TracingContext.read`](#tracing-headers) finds. Without it, name what you know: `posthog.Request(client, distinct_id: user_id.clone())`. A request without a caller's trace is part of the span that is open around it, if there is one. So do not open one around a server loop, or all requests share its trace.
- **Forked tasks are included.** Until a task opens a span itself, what it logs, captures or sends is in the first open span of the request. To name another span, provide `posthog.LogSpan(span.context())` around the fork.
- Events and exceptions that you capture yourself still name their person, for example with `with_tracing(tracing)`.
- Your own log gets every record and span as you wrote it, without the ids of the person.
- Give it a `provide` of its own, inside your `BeforeSend` layer.

A program that wants only some of this says so in the config:

| To leave out | Config |
| --- | --- |
| spans | no `traces` |
| log records | `logs: posthog.LogsConfig { layer_enabled: false }` |
| exceptions and steps | `log_exceptions: false` |

Around what is not a request, such as the start of the program or a job, provide `posthog.Request(client, .{})`. The requests inside it send their own records and spans, and nothing arrives twice. **On a server, do not leave it at one layer around all requests:** the steps of an exception would then be those of every request together.

### Tracing headers

Tracing headers link what your services do for one request. `X-POSTHOG-DISTINCT-ID` and `X-POSTHOG-SESSION-ID` carry the person and the browser session, which `posthog-js` sends to the hosts in its `tracing_headers`. The W3C `traceparent` carries the trace, and `tracestate` what other tracing systems say about it. The programs below also depend on Blood's `http` package.

**Read them** from a request with the function that your server has for a header:

```blood
fn handle(client: posthog.Client, request: http.Request) needs { posthog.Services, std.Log } {
    let tracing = posthog.TracingContext.read() { name => request.header(name) }
    provide { posthog.Request(client, tracing) } {
        std.Log.with_span("checkout", [.Str("otel.kind", "server")]) {
            std.Log.info("checkout started")
            let _ = client.capture(posthog.Event.new("", "Checked Out").with_tracing(tracing))
        }
    }
}
```

- `with_tracing` gives an event the person and the session, unless it has its own. An event without either is sent without a person profile.
- The span continues the caller's trace, with its `tracestate`, so the log records inside it are in the same trace as those of the caller. A logger takes the trace too: `client.logger(distinct_id: tracing.distinct_id, trace: tracing.trace)`.
- To continue another trace inside the request, name both on the span: `std.Log.span_at(.Info, "", other.trace, "checkout", [.Str("otel.trace_state", other.trace_state)])`. The spans inside it inherit the `tracestate`, which is sent with them, and not as an attribute. The log underneath sees the field.
- An exception gets `$trace_id` and `$span_id` from the open `std.Log` span of the `posthog.Request` layer, also with `capture_exception`. Outside a span, `posthog.Event.exception(e).with_tracing(tracing)` gives it those of the request.
- **Anyone can send these headers.** Never use them to decide who somebody is or what they may do. When you know the person, set the distinct id yourself.

**Send them** with the `posthog.TracingHeaders` layer around the requests to your own services:

```blood
fn fetch_orders(client: posthog.Client, move tracing: posthog.TracingContext) -> http.ClientResponse
    needs { posthog.Services } fails { http.ClientError } {
    provide {
        posthog.TracingHeaders(client,
            context: tracing,
            tracing_headers: ["orders.example.com"],
            trace_propagation_targets: ["https://orders.example.com"],
        )
    } {
        http.Client.execute(http.ClientRequest.get("https://orders.example.com/v1/orders"))?
    }
}
```

| Field | |
| --- | --- |
| `context` | the person, the session, the trace and its `tracestate` to pass on |
| `tracing_headers` | the hosts that get the person and the session, without scheme, port and path |
| `trace_propagation_targets` | the hosts that get a `traceparent` and a `tracestate`. With a scheme, such as `https://api.example.com:8443`, that origin only |
| `redirects` | `.Some(.{})`, an `http.RedirectConfig`, follows redirects and checks the host of each. Without it none is followed |

- Both lists are empty by default. `example.com` is that exact host. `*.example.com` is every subdomain of it, at any depth, but not `example.com` itself; `https://*.example.com:8443` works too. Requests to other hosts stay as they are.
- **With a wildcard, every subdomain gets the headers**, also one that somebody else hosts for you. List exact hosts unless all of them are yours. After `*.` there have to be two labels or more, so `*.com` and `*.internal` match nothing. `Reporter.warn` names such entries the first time that a client has any.
- The `traceparent` is the open `std.Log` span, then the trace of `context`, then a new trace for each request. One that the request already has stays.
- The `tracestate` of `context` goes along when the `traceparent` is in the same trace. A request with its own `traceparent` keeps its own `tracestate`, or none.
- The person and the session replace those that the request has. When one of them has characters outside ASCII, neither is sent.
- To follow redirects, set `redirects`, instead of a layer `http.Client.Redirects` of your own. In the wrong place that one takes the headers to whatever host a redirect leads to.

The headers do not need `traces` in the config. [Traces](#traces) sends the spans themselves. A `tracestate` that is not valid is left out, and the trace stays. One over 512 characters loses whole entries: first those over 128, then the last ones. When a request has several `tracestate` headers, only what your server's function returns is read, which is the first one for `http.Request.header`.

### Errors from your log

[`posthog.Request`](#one-layer-for-each-request) captures `std.Log.error` as an exception, with the stack trace of the call. Every record still reaches the log underneath. `log_exceptions: false` in the config turns this off.

**On a server (the default), provide it around each request, not around the server loop**, so that each error has the steps of its own request. Provide it in a function that takes the client:

```blood
pub fn main() {
    provide { posthog.Live, std.Log.Null, log.Stderr(.{}) } {
        let client = posthog.Client.new()
        defer client.shutdown()
        handle_request(client)
    }
}

fn handle_request(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, .{}) } {
        std.Log.info("checkout started", [.Uint("items", 3)])
        std.Log.error("payment failed", [.Str("order", "o-7")])
    }
}
```

The request and its forked tasks share the newest 32 KiB of `info` and `warn` records. Each logged or manually captured exception gets the steps so far. The next request starts empty, even on the same task. With `runtime: .Some(.Client)` for a single-user app, the steps are kept for the lifetime of the client. A crash report includes them only with `posthog.CrashSteps`: see [A user and steps in a crash report](#a-user-and-steps-in-a-crash-report).

`log.Stderr` is from Blood's own `log` package. Without a log of your own, `std.Log.Null` is enough.

The fields of an error become properties of its event, and its target becomes `log_target`. Fields whose name starts with `$` are left out. Keep the message constant and put what varies in fields, so that PostHog groups the errors. What your own `Reporter` or HTTP client logs while the SDK runs it is not captured, unless it logs from a task it started. Logging never waits for the network: the event goes out with the next `capture` or `flush`, or from `with_background_flush`.

**Log text and fields are sent to PostHog and can hold sensitive data.** Remove it in a [`BeforeSend`](#change-or-drop-events) layer, provided outside `posthog.Request`:

```blood
layer HideLogs: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> {
        .Some(event.without("$$exception_steps").without("order"))
    }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> { .Some(log.without("order")) }
    fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> { .Some(span.without("order")) }
}
```

The steps are a list of objects with `$message`, `$timestamp`, `$level`, the target as `$type`, and the fields. The text of an error is the `value` in `$exception_list`.

### Stack traces and crashes

Reading the call stack and reporting a crash take calls into the operating system, which Blood asks you to approve as `allow_ffi`. They are in the `posthog.native` package, so that a program without them needs no such approval. Add it next to `posthog` in `deps`:

```blood
Dep {
    name: "posthog.native"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.15.0", path: "native" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    allow_ffi: true
}
```

The `grants` stay as they are. Provide `posthog.native.Live` instead of `posthog.Live`. The rest of the API is the same, and:

- Caught errors get a stack trace. It is that of the `capture_exception` call, because a Blood failure does not record where it began, so capture close to the source.
- `supervise` reports crashes.

A trap (an index out of bounds, an integer overflow, a failed `assert`) or a segfault ends the program at once, so nothing inside it can report that. Run the program under `supervise` instead:

```blood
pub fn main() -> u8 {
    provide { posthog.native.Live } {
        posthog.supervise() {
            posthog.run(posthog.Client.new()) { client => run_app(client) }
            0
        }
    }
}
```

`supervise` starts a second copy of the program, which runs the block. The first copy waits, and when the second ends in a trap, a crash or a failure that nothing caught, reports it as a fatal exception. Create the client for your own events inside the block. `supervise` takes the same settings as `Client.new` and reads the same environment variables, so give both the same token and `host`, or neither.

- The exit status stays the same: 101 for a trap, 128 plus the signal for a crash, otherwise that of the block.
- The program's stderr passes through the first copy. On macOS and Linux it is still a terminal when yours is one, so colors stay. To read a password, turn echo off through stdin or `/dev/tty`: through stderr it reaches your terminal about 10 ms later, and what is typed before that shows. On Windows it is always a pipe. `SIGTERM`, `SIGHUP`, `SIGUSR1` and `SIGUSR2` are passed on.
- By default the report has no person or steps. Put what is true of the whole program in `defaults`: `posthog.supervise(defaults: ...) { ... }`.
- On Linux, a kill because memory ran out is reported as `OutOfMemory`, without a stack trace. See [Out of memory](#out-of-memory) for when it cannot be. A `SIGKILL` for another reason is not reported.

#### Out of memory

Linux ends a program that goes over the memory limit of its container or service with `SIGKILL`. `supervise` reports that when the kernel's own count of such kills, `memory.events.local` of the control group (`memory.events` before Linux 5.2), rose in the last seconds. So a `kill -9` or a forced stop is normally not taken for one. The count does not say which process was killed: when another process of the same group ran out of memory in about the ten seconds before a `kill -9`, the report is wrong. There is no report:

- When the kernel kills the whole group, and the first copy with it. Kubernetes asks for that by default with control groups v2. There are two ways around it:
  - Run the container as root with the capability `SYS_RESOURCE`. The first copy then protects itself, by lowering its own `oom_score_adj` to -1000, and reports the kill. The program is not protected, unless your code calls `supervise_program` for a second one while the first runs. For another user the added capability has no effect.
  - The kubelet setting `singleProcessOOMKill: true` makes the kernel kill only one process.
- With systemd's `OOMPolicy=kill`, which is not the default, the report may be lost even with that capability, because systemd ends the first copy itself.
- With control groups v1, and on macOS and Windows, where nothing says why the program was killed.

An allocation that the system refuses, for example under `ulimit -v`, is a trap like any other and is reported everywhere.

#### A user and steps in a crash report

In a **single-user program** on macOS or Linux, use `supervise_with_context` instead of `supervise` to pass an id and steps explicitly:

```blood
pub fn main() -> u8 {
    provide { posthog.native.Live } {
        posthog.supervise_with_context() { crash =>
            crash.set_user("user-1")
            crash.add_step("Opened cart")
            posthog.run(posthog.Client.new()) { client => run_app(client) }
            0
        }
    }
}
```

- There is one context for the whole process. **Never set it from a request on a server.** Nothing is inferred from events or logs. Leave out `set_user` to send just the steps.
- `set_user` starts over without earlier steps. Call `crash.clear()` on logout to forget both the user and the steps. A blank id or one over 1024 UTF-8 bytes also clears both.
- To make the program's `std.Log` records steps too, provide `posthog.CrashSteps(client, crash)` around its work, inside `posthog.Request` if you use that. It takes `info`, `warn` and `error`, with their fields, and needs a client with `runtime: .Some(.Client)`: on a server client it records nothing and warns once. The user still comes from `set_user` alone. Each such record writes the kept steps to the file before the log call returns, so keep the records of a hot path at `debug`.
- Only the latest 32 KiB of steps are kept. Each update writes to a private temporary file, unlinked before the first update, not to stderr. If the file is unavailable the report goes without context. Use an opaque id and keep secrets out of messages.

#### Without changing the program

`posthog-supervise` does the same for any Blood program. Build it once from a checkout of this repository, then put it in front of the command:

```sh
blood build posthog_supervise.main --release -o posthog-supervise

POSTHOG_PROJECT_TOKEN=phc_... POSTHOG_HOST=https://eu.i.posthog.com ./posthog-supervise ./app --port 8080
```

- Statuses, output and signals pass through as above. A missing token or a failed report changes nothing for the program.
- The status is 2 without a program to run, 127 when the program is not found and 126 when it cannot be run.
- Upload [debug symbols](#readable-stack-traces) for the program, not `posthog-supervise`. Run the executable directly, not through a shell script. On macOS and Linux the wrapper checks which binary the system loaded and where. If it cannot tell (for example, the program exited too soon or Linux restricts `/proc`), the report keeps the names and locations the program printed.
- Reports carry the program's file name as `program`, and not its arguments or environment. As with `supervise`, the program does not get your `BLOOD_BACKTRACE` setting.
- A program that calls `supervise` itself reports the crash instead, so it is reported once.

### Readable stack traces

A trap shows its function, file and line without any setup, except that text cut inside a character (`utf8_boundary`) may show the file and line only in its message. In a program built with `--symbols`, a crash also shows the functions that led to it. For the file and line of every frame, and for the stack traces of caught errors, PostHog needs the program's debug symbols. Build with `--symbols` and upload them with [`hog`](https://posthog.com/docs/cli/migrating) for every build you release, before it runs:

```sh
blood build app.main --release --symbols -o app

# macOS
hog error-tracking upload app.dSYM --include-source --release-name app --release-version 1.0.0
# Linux, where the symbols are in the program itself
hog error-tracking upload app --include-source --release-name app --release-version 1.0.0
```

`--include-source` also uploads the source files, so that PostHog shows the code around each line. Symbols belong to one exact build: release the binary that this command made.

Without `--symbols`, Linux builds have no id to match symbols by, so their errors are reported without a stack trace and their traps with only the function that trapped. After uploading, you can `strip` a Linux program: it keeps its id.

Stack traces with uploaded symbols work on macOS and on Linux, with glibc or musl (Alpine), with `posthog.native.Live`.

### Error tracking on Windows

Only error tracking is limited on Windows:

- Caught errors are reported with their type and message, but without a stack trace. Blood writes Windows debug symbols as PDB files, which PostHog cannot read yet.
- `supervise` and `posthog-supervise` report traps, crashes and uncaught failures, but with only the frames that have a name: the function that trapped, and in a program built with `--symbols` and run next to its PDB file, those that led to it. Uploaded symbols are not used.
- A crash has the name of its exception, such as `EXCEPTION_ACCESS_VIOLATION`, and the status 101 that Blood gives it. A program that Windows ends without an exception handler, such as for a corrupted heap, has the status 128 plus the closest signal.
- Windows has no signals to pass on. Ending the first copy ends the second too, and Ctrl-C reaches both.

### Default properties

`defaults` go on every event of a client:

```blood
let client = posthog.Client.new(
    project_token: token,
    defaults: posthog.Defaults.new().with("region", "eu").with_option("process_person_profile", false),
)
```

An event's own value wins, `null` included. `$set`, `$set_once`, `$groups` and `$group_set` merge member by member. A default for `process_person_profile` does not reach `$identify` and the other events listed above, because PostHog would ignore them.

### Change or drop events

To remove values by name from everything that is sent, provide `posthog.Redact` inside `posthog.Live`:

```blood
pub fn main() {
    provide { posthog.Live } {
        provide { posthog.Redact(["email", "card_number"]) } {
            // create the client here
        }
    }
}
```

It covers events, log records, spans and exception steps, also inside lists and objects. The names are exact. It does not read texts, such as that of an error or a log record. The `resource_attributes` of the config do not go through it.

For everything else, write a `posthog.BeforeSend` layer and provide it in the same place:

```blood
layer Redact: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> {
        if event.name() == "Internal" { return .None }
        .Some(event.without("email"))
    }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> { .Some(log.without("email")) }
    fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> { .Some(span.without("email")) }
}

pub fn main() {
    provide { posthog.Live } {
        provide { Redact } {
            // create the client here
        }
    }
}
```

A layer that is about one of the three only can leave the others to the layer underneath, with `needs { posthog.BeforeSend }` and `..` as its last line. **Those are then sent as they are:**

```blood
layer NoInternal: posthog.BeforeSend needs { posthog.BeforeSend } {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> {
        if event.name() == "Internal" { .None } else { posthog.BeforeSend.before_send(move event) }
    }
    ..
}
```

The hook sees the event with the defaults and the SDK's properties filled in, and nothing is added after it. It runs inside `capture`, which returns `.Dropped` for an event the hook drops. Read an event with `name`, `distinct_id`, `property` and `option`. Change it with `with_name`, `with_distinct_id`, `without`, `without_option` and the methods above. Change settings through `with_option`: a legacy property such as `$process_person_profile` does not replace an option that is already set. A hook that renames an event to `$identify` or a similar one must set `process_person_profile` itself.

### Lost events and failed flag requests

The SDK writes one line to stderr when events are lost, without event content, and one when a flags request fails. Each says what to change when the reason has one fix. To handle these in code, write a `posthog.Reporter` layer and provide it inside `posthog.Live`, like a `BeforeSend` layer:

```blood
layer Alerts: posthog.Reporter {
    fn lost(loss: posthog.Loss) {
        for e in loss.events {
            match e.reason {
                .Http { status } => page("PostHog answered $status"),
                .ShutdownOutage => page("PostHog cannot be reached"),
                _ => page(e.reason.code()),
            }
        }
    }
    fn lost_logs(loss: posthog.LogLoss) { page("lost ${loss.count} log records: ${loss.reason.code()}") }
    fn lost_spans(loss: posthog.SpanLoss) { page("lost ${loss.count} spans: ${loss.reason.code()}") }
    fn warn(message: str) { page(message) }
}
```

`lost` receives each event's uuid, name and reason. The reason is a `posthog.LossReason`: `.Http { status }`, `.Timeout`, `.MissingDistinctId`, PostHog's own refusal as `.Server { details }`, and the others that `blood show posthog.LossReason` lists. `reason.code()` is the name in the stderr line, such as `http_401` or PostHog's `invalid_options`, and `reason.hint()` is what to change. Events that `shutdown` could not send have the reason `.ShutdownTimeout`, `.ShutdownOutage` when it stopped because PostHog could not be reached, or `.ShutdownCancelled` when its task was cancelled. `shutdown` does not start a wait that would pass its timeout. An event that a full queue refuses arrives in `lost` too, with the reason `.QueueFull`. `warn` receives everything else as text: a failed flags request, a token that disables the client, and once for as long as it stays full, a full queue. The default reporter writes that one line and none for the refused events. `lost_logs` receives how many log records were lost and the reason, also for those that a full queue (`.QueueFull`) or the rate limit (`.RateLimited`) drops. `lost_spans` does the same for spans, with `.QueueFull` and `.TooManyOpenSpans`. A layer can leave these two out, and then `warn` gets a line. `debug` receives what `Config.debug` reports, and a layer can leave it out. A failed flags request loses no events: its flags read as missing, `flags.error()` says why, and the reads say it in `$feature_flag_error`.

The queue is in memory. A process that traps or is killed loses it.

## Tests

Provide `posthog.Test` instead of `posthog.Live`. Nothing leaves the process: a PostHog in memory answers the requests, the clock starts at 1970 and the environment is empty. Give flags their values, run your code, and read the events that arrived:

```blood
test "a checkout is captured with its flag" {
    provide { posthog.Test } {
        posthog.Test.set_flag("new-checkout", true)
        let client = posthog.Client.new(project_token: "phc_test")
        assert checkout(client, "user-1", 5)
        assert client.shutdown().is_complete()
        let events = posthog.Test.events_named("Checked Out")
        assert events.len() == 1 && events[0].distinct_id == "user-1"
        assert events[0].property("amount") == .Some(std.json.Value.from_u64(5))
    }
}
```

| Function | |
| --- | --- |
| `Test.set_flag(key, value)` | gives a flag a value for everybody: `true`, `false` or the key of a variant |
| `Test.set_flag_payload(key, payload)` | gives a flag a payload, from any `std.Json` value |
| `Test.respond_with(status)` | makes every later request end with a status: 503 for an outage, 401 for a wrong token, 200 to work again |
| `Test.events()`, `Test.event_names()`, `Test.events_named(name)` | the events that arrived, as `posthog.TestEvent` with `name`, `distinct_id`, `uuid`, `timestamp`, `properties` and `options` |
| `Test.logs()` | the log records that arrived, as `posthog.TestLog` with `body`, `level`, `attributes`, `resource`, `timestamp`, `trace_id`, `span_id` and `trace_flags` |
| `Test.spans()` | the spans that arrived, as `posthog.TestSpan` with `name`, `kind`, `status`, `status_message`, `trace_id`, `span_id`, `parent_span_id`, `start`, `end`, `attributes`, `events` and `resource` |
| `Test.flag_requests()` | how often flags were evaluated |
| `Test.lost()`, `Test.lost_logs()`, `Test.lost_spans()`, `Test.warnings()` | what the SDK reported instead of writing it to stderr: lost events, lost log records and spans as a count for each reason, and the rest |

The whole SDK runs, so the events are those PostHog would get: with the defaults, after your `BeforeSend` layer, and only once they are sent by `flush`, `shutdown` or the end of `run`. Retries wait on the test clock and take no time. `posthog.Test` does not check the project token, apply PostHog's limits or decide a flag from its rules.

To capture real stack traces without sending anything, provide `posthog.native.Test` instead. Use the same `posthog.Test` functions to read events. This needs the [native package](#stack-traces-and-crashes) and a binary with a debug ID. On Linux, use `blood build` with `--symbols` for the test program: `blood test` binaries have no build ID. Resolving addresses against uploaded symbols still needs PostHog.

## WebAssembly

Events, feature flags and caught errors also work in Blood programs compiled to WebAssembly, in browsers and in JavaScript runtimes such as Node. Add `posthog.web` next to `posthog` in `deps`:

```blood
Dep {
    name: "posthog.web"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.15.0", path: "web" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    allow_ffi: true
    allow_callbacks: ["posthog_web_host"]
}
```

The `grants` stay as they are. `allow_ffi` is for the calls into JavaScript, and `allow_callbacks` for the function through which JavaScript flushes a client that you [keep between calls](#flushing-between-calls). Provide `posthog.web.Live` instead of `posthog.Live`. Both targets need Clang and `wasm-ld` from LLVM 18 or later.

### Freestanding WebAssembly

For browsers and JavaScript runtimes, pass the token and user as UTF-8:

```blood
@export("checkout")
pub fn checkout(token: [u8], user: [u8]) {
    provide { posthog.web.Live } {
        let client = posthog.Client.new(project_token: std.text.from_utf8_lossy(token), disable_geoip: false)
        defer client.shutdown()
        let _ = client.capture(posthog.Event.new(std.text.from_utf8_lossy(user), "Checked Out"))
    }
}
```

The export has to be named in your `package.blood` too: `ffi: Ffi { symbols: ["checkout"] }`.

Build it as a library:

```sh
blood build app --release --emit cdylib --target wasm32-unknown-unknown -o app.wasm
```

Copy the loader files next to the result. The installed package has those of its version, so copy them again after an upgrade:

```sh
cp "$(blood pkg info posthog.web | sed -n 's/^ *cached: //p')"/*.js . && chmod u+w posthog*.js
```

Loader files that are too old for the module fail with an error that names what they lack.

| File | Runs in | Needs |
| --- | --- | --- |
| `posthog-instance.js` with `posthog-crash.js`, `posthog-async.js` and `posthog.js` beside it | browser pages, Node 24 or later, Bun, Deno, Cloudflare Workers | [JSPI](https://github.com/WebAssembly/js-promise-integration), which lets WebAssembly wait for a promise. Check for `WebAssembly.Suspending` |
| `posthog.js` alone | a browser's [Web Worker](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API) | nothing else, so it also works in browsers without JSPI |

With JSPI, compile the module once. Pass strings or `Uint8Array`s for `[u8]` arguments. `call` copies them and frees the buffers when the export returns:

```js
import { posthogInstance } from "./posthog-instance.js";

const app = await posthogInstance(module);
await app.call("checkout", token, user);
```

There is no environment, but the loader can stand in for it. Pass the variables as `env`, and leave `project_token` and `host` out of `Client.new`:

```js
const app = await posthogInstance(module, { env: { POSTHOG_PROJECT_TOKEN: "phc_...", POSTHOG_HOST: "https://eu.i.posthog.com" } });
```

The module gets only what the SDK reads: `POSTHOG_PROJECT_TOKEN`, `POSTHOG_HOST`, `POSTHOG_DEBUG`, `POSTHOG_RELEASE_ID`, `POSTHOG_RUNTIME` and `OTEL_SERVICE_NAME`. On a server you can therefore pass `process.env`. `posthogWasi`, `posthogAsync` and `posthogImports` take `env` too.

Calls on one instance take turns, even while an export waits for the network. For concurrent requests, use a pool, which runs each call on a free instance of its own:

```js
import { posthogPool } from "./posthog-instance.js";

const pool = posthogPool(module, { size: 8 });
await pool.call("checkout", token, user);
```

It makes up to `size` instances (default 8) when they are needed, and further calls wait their turn. After a trap it replaces the instance. The other options are those of `posthogInstance`. An export that a pool runs shuts its client down before it returns, as `checkout` does: a client [kept between calls](#flushing-between-calls) belongs to one instance, so `posthog.web.keep` returns zero in a pool. On Cloudflare Workers, call `await posthogInstance(module)` inside each request handler instead, because one request may not wait for another. Instances share compiled code, not memory. If you use the lower-level `posthogAsync` directly, wrap every export with the same `posthog.wrap` and never allocate or free memory while an export is suspended.

With `posthog.js`, call the exports directly, from a worker. [`worker.js`](example/page/worker.js) of the [demo](example) does that.

```js
let app;
app = (await WebAssembly.instantiate(module, { env: posthogImports(() => app.memory) })).exports;
```

### Flushing between calls

For a long-lived page or server with JSPI, keep the Blood client between calls. Pass it to `posthog.web.keep` in one export and borrow it in the others, all named in `ffi.symbols`:

```blood
@export("connect_client")
pub fn connect_client(token: [u8]) -> u64 {
    provide { posthog.web.Live } {
        posthog.web.keep(posthog.Client.new(project_token: std.text.from_utf8_lossy(token)))
    }
}

@export("track")
pub fn track(handle: u64, user: [u8]) -> bool {
    provide { posthog.web.Live } {
        std.hot.try_with_box<posthog.Client, bool>(handle, { client =>
            client.capture(posthog.Event.new(std.text.from_utf8_lossy(user), "Checked Out")).is_queued()
        }) ?? false
    }
}
```

```js
const handle = await app.call("connect_client", token);
await app.call("track", handle, user);
// Before the program ends, or when it no longer needs the client:
const complete = await app.shutdown();
if (!complete) console.warn("Not all events, logs and spans were sent");
```

The instance flushes a kept client by itself, as `run` does in native programs: every `flush_interval_ms`, and at once when a queue reaches `flush_at`. `capture` does not wait for the network. When a page is hidden, the instance flushes too, since a page may be closed without another event. That is best effort: a browser may still end the page first, and a request over 60 kB does not outlive it.

- `await app.flush()` sends now, and says whether everything arrived.
- `await app.shutdown(handle)` sends the rest and releases one client. Without a handle it does so for all of them.
- A timer runs only while something is queued, and does not keep Node running. Call `shutdown` before the process ends.
- On Cloudflare Workers, timers end with the request, and one request may not wait for another. Use an instance for each request, and send after the response with `ctx.waitUntil(app.shutdown())`.
- A handle belongs to one instance. Never accept one from a user. `keep` returns zero if it could not reserve a slot.
- `app.background(handle, 5000)` sets one interval for events, logs and spans, in milliseconds, instead of those of the client.

Losses and warnings go to the console. To flush with a `posthog.Reporter` of your own, export `posthog.web.tick` and `posthog.web.shutdown` under the names `posthog_web_tick` and `posthog_web_shutdown`, inside your layers. The instance then calls these, `app.flush()` says only whether the queues are empty, and events, logs and spans are sent together when the first of them is due.

### Together with posthog-js

On a page that has [posthog-js](https://posthog.com/docs/libraries/js), pass it to the instance, or a function that returns it if it loads later:

```js
import posthog from "posthog-js";

const app = await posthogInstance(module, { posthogJs: posthog });
```

`posthog.web.Page` then has its person, session, groups and flags:

```blood
@export("pay_now")
pub fn pay_now(token: [u8], amount: u32) -> bool {
    provide { posthog.web.Live } {
        let client = posthog.Client.new(project_token: std.text.from_utf8_lossy(token), disable_geoip: false)
        defer client.shutdown()
        let page = posthog.web.Page.current()
        let _ = client.capture(page.event("Paid").with("amount", amount))
        page.is_enabled("new-checkout")
    }
}
```

- `page.event(name)` is an event of the page's person, session and groups. `page.link(event)` adds them to an event you have, such as `posthog.Event.exception(e)`. For logs, use `client.logger(distinct_id: page.distinct_id(), session_id: page.session_id())`.
- A visitor whom posthog-js gives no person profile gets none from these events either.
- `page.flag(key)`, `page.is_enabled(key)` and `page.flag_payload(key)` read the flags that posthog-js has, without a request. posthog-js reports the read, so it counts once for the page. They have no value until posthog-js has loaded its flags.
- **Nothing is captured after the person opted out, or before posthog-js has loaded.** Consent has to be there when `app.call` is made and when the export runs. `crashReports` sends no trap without it either. A `BeforeSend` layer of your own takes the place of the one that sees to this, so check `posthog.web.is_capturing()` in it.
- Everything belongs to the person at the time of `app.call`, also when somebody else signs in before its turn. Call `Page.current()` in each export instead of keeping it.
- In posthog-js's cookieless modes nothing is captured for a visitor without consent, because this SDK cannot capture without ids as posthog-js does.
- This needs JSPI and posthog-js on the same page. A Web Worker cannot reach the page's posthog-js.

### WASI Preview 1 on Node

Node 24 or later can also load a `wasm32-wasip1` library. Node's experimental `node:wasi` supplies the WASI imports. HTTP still goes through JavaScript's `fetch` and JSPI, so a standalone WASI runtime is not enough.

Blood does not export `blood_alloc` on this target. Instead of passing strings from JavaScript as above, use scalar arguments and build the strings in Blood. For example, put `ffi: Ffi { symbols: ["checkout_by_id"] }` in `package.blood` and replace `phc_...` with your project token:

```blood
@export("checkout_by_id")
pub fn checkout_by_id(user: u32) {
    provide { posthog.web.Live } {
        let client = posthog.Client.new(project_token: "phc_...")
        defer client.shutdown()
        let _ = client.capture(posthog.Event.new("user-$user", "Checked Out"))
    }
}
```

Build a `cdylib`, not a command with `_start`:

```sh
blood build app --release --emit cdylib --target wasm32-wasip1 -o app.wasm
```

Copy the loader files as above: this target uses `posthog-wasi.js`, `posthog-async.js` and `posthog.js`. In `run.mjs`, wrap each export by name and await it. Calls on one instance run one at a time.

```js
import { readFile } from "node:fs/promises";
import { posthogWasi } from "./posthog-wasi.js";

const module = await WebAssembly.compile(await readFile("app.wasm"));
const app = await posthogWasi(module);
const checkout = app.wrap("checkout_by_id");
await checkout(42);
```

### Differences from native programs

- Periodic sends need [a kept client](#flushing-between-calls). `with_background_flush` sends when the queue is full and when its block ends, not every `flush_interval_ms`. Call `flush` before the page or program can close: events still in the queue are lost.
- Redirects are followed only within the same origin, except that a browser hides them from a page, where they fail, and follows them anywhere for a worker.
- In a browser, set `disable_geoip: false` to look up the location, since requests come from the user's own address.
- PostHog treats headless Chrome as a bot and gives it no feature flags, which matters for browser tests.
- Caught errors have a type and a message, but no stack trace. For traps that escape an export, use [the JavaScript supervisor](#webassembly-crash-reports).

### WebAssembly crash reports

With `crashReports`, the loader sends a fatal `$exception` when a trap escapes an export:

```js
const app = await posthogInstance(module, {
    crashReports: { projectToken: "phc_...", host: "https://eu.i.posthog.com", distinctId: user },
});
```

`projectToken` and `host` can come from `env` instead: `crashReports: true`. `distinctId` can be a function, for a person who signs in later. It is read when a call is made. Without it the report has the person of [`posthogJs`](#together-with-posthog-js), whose session it has in any case, and no person without `posthogJs`. The host needs `https://`, except on the same machine. The report is sent once and does not use the module, whose queued events a trap loses. `app.call` waits for it before it throws the trap, for at most five seconds, so that the report is not lost when the program ends because of the trap.

Build with `--symbols` for the functions of the trap. A release build without it has no names, and the report then has only the kind of trap. It makes the module about a tenth larger.

To report through a client of your own, such as an initialized `posthog-js`, pass `captureCrash` instead. It gets every trap, also with `posthogJs`: that client decides about consent.

```js
const app = await posthogInstance(module, {
    captureCrash: (event, properties) => analytics.capture(event, properties),
});
```

For a lower-level loader, import `superviseWasm` from `posthog-crash.js` and call `await superviseWasm(instance.exports, () => checkout(...args), captureCrash)`. The supervisor waits for the callback and rethrows the original `WebAssembly.RuntimeError`, even if reporting fails. Discard the failed instance. It reports Blood trap codes and named Blood frames when available, not arguments or the JavaScript stack. Blood emits no source lines for Wasm. Other JavaScript errors pass through without a report.

## Develop

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and release the SDK.

## License

[MIT](LICENSE)
