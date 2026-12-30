---
name: posthog
description: Add PostHog to a Blood program with the `posthog` package (bloody-posthog) - product analytics events, feature flags, error tracking, crash reports, logs and distributed tracing on macOS, Linux, Windows and WebAssembly. Use when a task touches `.blood` code that imports `posthog` or `posthog.web`, or asks to capture events, identify people, check flags or experiments, report errors, traps or crashes, or send spans or traces from Blood.
---

# PostHog for Blood

Written for SDK `v0.14.0` and Blood `0.0.27`. The SDK is a proof of concept, not production ready: say so before adding it to a production program.

Do not carry over APIs from PostHog's other SDKs. There is no global client, `posthog.init`, `client.identify(..)` or `client.is_feature_enabled(..)`. If a method is not in this skill, look it up in [references/api.txt](references/api.txt), or with `blood map --sig --docs 'posthog.*'`, before using it.

Check the version first: the `tag` of the `posthog` dependency in `package.blood` has to be the version above. With another one, read the skill of that tag instead: `https://github.com/PostHog/bloody-posthog/tree/<tag>/posthog/skill`. The `posthog` package has its skill in its `skill` folder, so the one in Blood's package cache is always that of the installed version. `blood pkg info posthog` prints the folder of the installed package as `cached:`, and the skill is its `skill` folder. To move a program to a newer version: [upgrading.md](references/upgrading.md).

## Read next

| Task | Read |
|---|---|
| Events, people, groups, batching, `BeforeSend` | [product-analytics.md](references/product-analytics.md) |
| Flags, variants, payloads, experiments | [feature-flags.md](references/feature-flags.md) |
| PostHog Logs, `std.Log` | [logs.md](references/logs.md) |
| Distributed tracing, spans, `std.Log.with_span`, the `otel` package | [traces.md](references/traces.md) |
| Caught errors, crashes, stack traces, `std.Log.error` as an exception | [error-tracking.md](references/error-tracking.md) |
| Link services: `traceparent`, session and person headers | [tracing-headers.md](references/tracing-headers.md) |
| Windows, browsers, Node, WASI Preview 1, Bun, Deno, Cloudflare Workers | [platforms.md](references/platforms.md) |
| A newer version of the SDK, `blood rewrite` | [upgrading.md](references/upgrading.md) |
| A whole program with tests, and one request with its trace, logs and exceptions | [example-native.md](references/example-native.md) |
| A whole WebAssembly module and its loader | [example-web.md](references/example-web.md) |
| Every public signature, field and variant, and the functions of the JavaScript loaders | [api.txt](references/api.txt) |

## What works where

| | macOS | Linux (glibc or musl) | Windows | WebAssembly (browser, Node 24+, Bun, Deno, Workers) |
|---|---|---|---|---|
| Events | yes | yes | yes | yes |
| Feature flags | yes | yes | yes | yes |
| Logs | yes | yes | yes | yes |
| Traces | yes | yes | yes | yes |
| Caught errors | yes | yes | yes | yes |
| Their stack traces | with `posthog.native` | with `posthog.native` and `--symbols` | no | no |
| Crash reports | with `posthog.native` | with `posthog.native` | with `posthog.native` | escaping traps via host `captureCrash` |
| Sending in the background | yes | yes | yes | with `app.background` on a JSPI instance |
| Provide | `posthog.Live`, or `posthog.native.Live` | the same | the same | `posthog.web.Live` |
| In tests, provide | `posthog.Test` or `posthog.native.Test` | `posthog.Test` or `posthog.native.Test` | `posthog.Test` | `posthog.Test` |

WASI Preview 1 needs Node 24+ with JSPI and [`posthog-wasi.js`](references/platforms.md#wasi-preview-1-on-node). A standalone WASI runtime cannot supply the SDK's JavaScript imports.

**Not in the SDK on any platform:** local flag evaluation, flag bootstrapping, flag overrides outside tests, autocapture, pageviews, sessions, session replay, surveys, AI capture, a stored or generated anonymous id, and a queue on disk. Do not invent an API for these. Tell the user.

## Install

In `package.blood`, then run `blood pkg lock`:

```blood
deps: [
    Dep {
        name: "posthog"
        source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.14.0", path: "posthog" }
        caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    }
]
grants: [
    Grant { via: ["posthog", "http"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
    Grant { via: ["posthog", "http", "schedule"], source: .Blood, caps: [.Clock] }
    Grant { via: ["posthog", "http", "tls"], source: .Blood, caps: [.Fs] }
    Grant { via: ["posthog", "http", "tls.io"], source: .Blood, caps: [.Fs, .Net] }
]
```

Then run [`scripts/check-install.sh`](scripts/check-install.sh) with the folder of `package.blood`. It prints every line that is missing, and `ok` when none is.

- In a workspace, `grants` go in `workspace.blood`.
- Blood allows one `Grant` per target. If the program already depends on `http`, drop the first grant and start the others at `http`: `["http", "schedule"]`, `["http", "tls"]`, `["http", "tls.io"]`. If it depends on `tls`, drop the grant for that one.
- The `caps` need the user's approval. Do not trim them: HTTPS needs them.
- Native stack traces and crash reports need a second package, `posthog.native`, which also needs `allow_ffi`: [error-tracking.md](references/error-tracking.md#stack-traces-and-crashes-need-posthognative). Add it only when the user wants them.
- WebAssembly needs a second package: [platforms.md](references/platforms.md).
- Only a program that makes spans with Blood's `otel` package needs `posthog.otel`: [traces.md](references/traces.md#the-otel-package).
- Without the script, `blood pkg add https://github.com/PostHog/bloody-posthog.git --tag v0.14.0 --path posthog --caps=.Clock,.Env,.Fs,.Net,.Process,.Random,.Scheduler,.Stdio --dry-run` prints the grants and changes nothing.

## Start here

```blood
namespace app

pub fn main() {
    provide { posthog.Live } {
        posthog.run(posthog.Client.new()) { client => serve(client) }
    }
}

fn serve(client: posthog.Client) needs { posthog.Services } {
    let _ = client.capture(posthog.Event.new("user-1", "Signed Up").with("plan", "pro").with("seats", 3u64))
}
```

- `Client.new()` reads `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST`. What the code passes wins: `posthog.Client.new(project_token: token, host: "https://eu.i.posthog.com")`.
- Every setting is passed by name, the token too. `posthog.Client.new(flush_at: 20)` changes a setting and keeps the token of the environment.
- `run` flushes in the background while its block runs, and shuts the client down when the block ends, also when it fails. Evaluate flags inside the block.

## Rules

1. **Token:** use the project token (`phc_...`). A blank token or a personal API key (`phx_...`) gives a client that sends nothing, with one line on stderr.
2. **Host:** the default is US. EU projects need `https://eu.i.posthog.com`, as `host:` in code or as `POSTHOG_HOST` in the environment. `Client.new` and `supervise` both read it, so set it once in the environment, or pass it to both.
3. **One client per program**, passed by reference. Do not make one per request: it sends at once, and forgets which flag reads it reported.
4. **Wrap the program's work in `posthog.run(client) { client => .. }`.** It keeps `capture` off the network and shuts the client down. Only without it: `defer client.shutdown()` right after `Client.new`, which the compiler insists on, and `client.with_background_flush() { .. }` around long-running work, or the capture that reaches `flush_at` waits for the network, up to minutes in an outage.
5. **A trap or a kill loses the queue**, which is only in memory.
6. **Pass the distinct id every time.** The client remembers no person. Never use one shared id, such as `"server"`, for different people.
7. **Failures do not surface as Blood failures.** `capture` returns what became of the event (`.Queued`, `.Disabled`, `.Dropped`, `.Refused { reason }`), flags read as missing with the cause in `flags.error()`, and the reason goes to stderr or your `Reporter`. Always write a safe default for a missing flag.
8. **Do not send secrets or personal data** in properties, errors, log fields or spans. Remove what slips through by name with `posthog.Redact(["email"])`, which covers events, logs and spans. For texts, or to drop something, write a `BeforeSend` layer with all three operations: `before_send` for events, `before_send_log` for logs, `before_send_span` for spans. Ending the layer with `..` leaves out operations, and **sends what they are about as it is**.

## Layers

Most of the SDK is a layer that the program provides. Where a layer goes decides what it sees:

| Layer | Does | Provide it |
|---|---|---|
| `posthog.Live`, `posthog.native.Live`, `posthog.web.Live` | everything a client needs | once in `main`, or in each export on WebAssembly |
| `posthog.Test`, `posthog.native.Test` | answers the SDK in memory | in each test, instead of `Live` |
| `posthog.Redact(["email"])` | removes values by name from events, logs, spans and exception steps | the same as your own `BeforeSend` |
| your `posthog.BeforeSend` or `posthog.Reporter` | changes or drops what is sent, gets losses | in a second `provide` inside `Live` |
| **`posthog.Request(client, tracing)`** | logs, spans, exceptions of `std.Log.error` and their steps for one request, with its person and trace, also in forked tasks | once for each request, in a `provide` of its own. **Start with this one on a server**, instead of the next five |
| `posthog.Logs(client)` | sends `std.Log` records to Logs | around the program's work, in a function that takes the client |
| `posthog.Traces(client)` | sends `std.Log` spans, with `traces` in the config | the same. It can share a `provide` with `Logs` |
| `posthog.ExceptionSteps(client)` | makes an exception of `std.Log.error`, with the steps of one request | once for each request, in a `provide` of its own inside `Logs` and `Traces` |
| `posthog.LogExceptions(client)` | the same without steps, or with them in a single-user program | once, in a `provide` of its own, in place of `ExceptionSteps` |
| `posthog.LogsFor(distinct_id: ..)` | links records and spans to a person and a session | for each request, inside the layers above and around its first span |
| `posthog.LogSpan(span.context())` | carries a span into forked tasks: their records, spans, exceptions and tracing headers | around the forks |
| `posthog.LogsStdio(client, .{})` | sends printed lines to Logs | around the code that prints |
| `posthog.TracingHeaders(client, ..)` | adds tracing headers to the program's own HTTP requests | around those requests |

The layers of one client never send the same record or span twice, however they are combined. Every layer that takes the client goes in a function that **takes** the client, not in the one that creates it. `handle_request` in [example-native.md](references/example-native.md) is one request, and its test.

## Compiler errors to expect

| Error | Fix |
|---|---|
| `unbound_name` on `"$session_id"` | `$` interpolates: write `"$$session_id"`, also in `event.name() == "$$exception"` |
| `untyped_literal` in `.with("seats", 3)` | give it a type: `3u64`, `1.5f64` |
| `trait_impl`: no `std.Json` for `[str; 2]` | bind it first: `let tags: Vec<str> = ["a", "b"]` |
| `type_mismatch` on `client.capture(..)`, `client.flush()` or `client.shutdown()` as the last line of a block | they return a value: `let _ = client.capture(..)` |
| `type_mismatch`: expected `posthog.Config`, found `str` on `Client.new(token)` or `supervise(token)` | the token has a name: `posthog.Client.new(project_token: token)` |
| `dot_call`: no method `.is_some` on `posthog.Captured` | `capture` returns no `Option`: use `.is_queued()` or `.uuid()` |
| `service_wiring` | add `needs { posthog.Services }`. `run` and `with_background_flush` also need `std.tasks.Tasks`, `Client.new` needs `std.sys.Env`, `supervise` needs `posthog.SupervisorServices` |
| `service_wiring`: needs `posthog.Environment` | `supervise` needs the `posthog.native` package: provide `posthog.native.Live` instead of `posthog.Live` |
| `linear_not_consumed` on `client` | pass it to `posthog.run`, or `defer client.shutdown()` |
| `live_view` when moving a client into `run` with flags that borrow it | evaluate inside `run`, or bring them in with `flags.detach()` and `client.attach_flags(kept)`. `with_background_flush` can use flags evaluated earlier |
| `trait_impl`: no `std.Show` for an error | `@derive(Show)` on the error type |
| `type_mismatch` on `catch { e => .. }` | several error types need an arm each |
| `ambiguous_provider` | provide your own `BeforeSend` or `Reporter` layer in a second `provide` inside `posthog.Live` |
| `layer_service_mismatch`: missing `before_send_log` or `before_send_span` | write the operation, or use `posthog.Redact`: see rule 8. `needs { posthog.BeforeSend }` with `..` as the last line also compiles, and sends logs and spans unredacted |
| `layer_captures_borrow` on `posthog.LogExceptions(client)` | provide it in a function that takes the client |
| `provider_cycle` on a `provide` with `posthog.Request(client, ..)` or `posthog.ExceptionSteps(client)` | not the fix that the message names: give it a `provide` of its own |
| `unsupported link: bad_callback` | Blood cannot link a `provide` with a `fork` inside it, written in the block of `std.Log.with_span`: move the `provide` to a function of its own |
| `type_mismatch`: expected another type, found `posthog.LogContext` on `client.logger(..)` | a logger takes a `posthog.LoggerContext`, or named settings: `client.logger(distinct_id: id)`. `LogContext` is for `posthog.LogsFor` |
| `non_exhaustive_match` on a `posthog.LossReason` | a version can add a case, as `.RateLimited` and `.TooManyOpenSpans` were: end the `match` with `_ =>` |

## Config

`posthog.Client.new(project_token: .., host: .., flush_at: ..)`. `supervise` takes the same fields.

| Field | Default | |
|---|---|---|
| `project_token` | `POSTHOG_PROJECT_TOKEN` | the project's `phc_...` token |
| `host` | `POSTHOG_HOST`, or `https://us.i.posthog.com` | |
| `flush_at` | 100 | queued events that trigger a send |
| `flush_interval_ms` | 5000 | only inside `with_background_flush`, and not on WebAssembly |
| `max_batch_size` | 100 | |
| `max_queue_size` | 10000 | **new** events are dropped beyond it, so that one returned as `.Queued` never makes room for another. Logs drop the oldest, spans the new ones |
| `request_capture_max_retries` | 3 | at most 10 |
| `request_capture_timeout_ms` | 15000 | for each attempt, `0` for no request timeout |
| `shutdown_timeout_ms` | 30000 | for `shutdown`, and again for the end of `with_background_flush` |
| `request_flags_max_retries` | 1 | at most 10 |
| `request_flags_timeout_ms` | 3000 | for each attempt |
| `compression` | `.Gzip` | or `.None` |
| `logs` | none | `posthog.LogsConfig`: see [logs.md](references/logs.md) |
| `traces` | none, which is off | `.Some(posthog.TracesConfig {})`: see [traces.md](references/traces.md) |
| `disable_geoip` | `true` | `false` in a browser or an app on the person's device |
| `defaults` | none | `posthog.Defaults` for every event |
| `disabled` | `false` | sends nothing. In tests, provide `posthog.Test` instead |
| `debug` | `false` | writes every request and its answer to stderr |
| `runtime` | none | `.Some(.Client)` for a program on a person's own device, such as a desktop app. Without it, PostHog treats the program as a server and leaves out flags limited to clients |

Avoid flushing the same client from a task that your HTTP client waits for. A second `flush` stops waiting if a send makes no progress for the request timeout plus a second (about 16 seconds when the timeout is `0`). It reports `stopped: .Some(.SendInProgress)`, also if the request is just slow. The request keeps running, and what is queued stays queued: flush again later.

Environment variables, on native platforms only:

| Variable | Read by | |
|---|---|---|
| `POSTHOG_PROJECT_TOKEN` | a client or `supervise` without a token in the code | the project token |
| `POSTHOG_HOST` | a client or `supervise` without `host` in the code | `host` |
| `POSTHOG_DEBUG=1` | every client | the same as `debug: true`, without a new build |
| `POSTHOG_RUNTIME=client` | every client without `runtime` | the same as `runtime: .Some(.Client)` |
| `POSTHOG_RELEASE_ID` | every client | sent as `$release_id` |

A blank value counts as unset. The code always wins, so a program that must not follow the environment passes its token and `host` itself.

## Local or self-hosted PostHog

Native programs refuse `http://` and private addresses. Events are lost with `http_not_allowed` or `private_address_not_allowed`, and flags fail with `connection_error`. For development, add `http` as a dependency (which changes the grants: run `scripts/check-install.sh`) and allow them:

```blood
pub fn main() {
    provide { posthog.Live } {
        provide { http.ClientFetch(http.ClientFetchConfig { allow_http: true, allow_private_ips: true }) } {
            posthog.run(posthog.Client.new()) { client => serve(client) }
        }
    }
}
```

Never ship this for a public host: the token and events would travel unencrypted.

## Tests

Provide `posthog.Test` instead of `posthog.Live`. Nothing leaves the process, and no token is needed:

```blood
test "a person with the flag gets the new checkout" {
    provide { posthog.Test } {
        posthog.Test.set_flag("new-checkout", true)
        let client = posthog.Client.new(project_token: "phc_test")
        assert checkout(client, "user-1", 5)
        assert client.shutdown().is_complete()
        let events = posthog.Test.events_named("Checked Out")
        assert events.len() == 1 && events[0].distinct_id == "user-1"
        assert events[0].property("$$feature/new-checkout") == .Some(.Bool { value: true })
    }
}
```

| Function | |
|---|---|
| `Test.set_flag(key, value)` | `true`, `false` or a variant's key, for everybody. A flag that was not set reads as missing |
| `Test.set_flag_payload(key, payload)` | any `std.Json` value. Bind a list first: `let xs: Vec<u64> = [1, 2]` |
| `Test.respond_with(status)` | every later request ends with it: 503 for an outage, 401 for a wrong token, 200 to work again |
| `Test.events()`, `Test.event_names()`, `Test.events_named(name)` | the events that arrived, as `posthog.TestEvent`: `name`, `distinct_id`, `uuid`, `timestamp`, `properties`, `options`, and `property(key)` |
| `Test.logs()` | the log records that arrived, as `posthog.TestLog`: `body`, `level`, `attributes`, `resource`, `timestamp`, `trace_id`, `span_id`, `trace_flags`, and `attribute(key)` |
| `Test.spans()` | the spans that arrived, as `posthog.TestSpan`: `name`, `kind`, `status`, `status_message`, `trace_id`, `span_id`, `parent_span_id`, `start`, `end`, `attributes`, `events`, `links`, `resource`, and `attribute(key)` |
| `Test.flag_requests()` | how often flags were evaluated |
| `Test.lost()`, `Test.lost_logs()`, `Test.lost_spans()`, `Test.warnings()` | what would be on stderr: lost events, lost log records and spans (`count` and `reason`), and the rest |

- **An event arrives when it is sent**, not when it is captured: read `Test.events()` after `flush`, `shutdown` or the end of `run`.
- The SDK's own events arrive too: `$feature_flag_called` for each flag read, `$exception` for a captured error.
- Compare a property with a `std.json.Value`: `.Some(.Str { value: "pro" })`, `.Some(.Bool { value: true })`, `.Some(std.json.Value.from_u64(5))`.
- Provide your own `BeforeSend` layer inside, as with `Live`: `provide { posthog.Test } { provide { Redact } { .. } }`.
- It does not check the token, apply PostHog's limits, or decide a flag from its rules, and errors have no stack trace by default. For real native frames in memory, provide `posthog.native.Test` in a binary with a debug ID (on Linux build it with `--symbols`). `disabled: true` is only for turning the SDK off: `capture` then returns `.Disabled`.
- Never use a real token in tests.

[example-native.md](references/example-native.md) has more tests.

## Before you finish

1. `blood check && blood lint && blood test`.
2. Run the program once with a real token and `POSTHOG_DEBUG=1`. Stderr then has a line for every request:

   ```
   posthog: debug: client ready: host=https://us.i.posthog.com runtime=server flush_at=100 lib=posthog-blood/X.Y.Z
   posthog: debug: queued "Signed Up" as 0199c3e8-4c7b-7e2e-9f21-2b6d5a1c9e00
   posthog: debug: POST https://us.i.posthog.com/i/v1/analytics/events: 200 for 1 event(s), attempt 1
   posthog: debug: automatic flush: 1 event(s) sent, 0 lost, 0 still queued
   ```

   It worked when the events you expect are `queued`, a `POST` to `/i/v1/analytics/events` answers `200`, and no line is without `debug:`. In code, `client.flush()` returns the same numbers: `report.sent`, `report.lost`, `report.queued`.
3. A `200` means PostHog took the events, not that they are right. When the PostHog MCP server or the `ph` CLI is available, query the project for the event by its name or uuid and check its person and properties. Otherwise ask the user to look at the project's activity view.
4. Logs, spans and exceptions have lines and checks of their own: [logs.md](references/logs.md#check-that-it-works), [traces.md](references/traces.md#check-that-it-works), [error-tracking.md](references/error-tracking.md#check-that-it-works).

A line without `debug:` is a problem, and ends with what to change:

| On stderr | Meaning |
|---|---|
| `no project token` | `POSTHOG_PROJECT_TOKEN` is unset or blank, or the code passes an empty token |
| `http_401` | the token is wrong, or belongs to the other region: check `host` |
| `http_not_allowed`, `private_address_not_allowed` | `host` is `http://` or a local address: see [Local or self-hosted PostHog](#local-or-self-hosted-posthog) |
| `missing_event_name`, `missing_distinct_id`, `missing_group` | a blank name or id |
| `unserializable_property` | a property is not valid JSON or is nested deeper than 120 levels. The whole event is dropped |
| `the event queue is full` | an outage, or events come faster than they are sent |
| `log record(s) lost`, `the log queue is full`, `log records in 10000 ms` | see [logs.md](references/logs.md#sending) |
| `span(s) lost`, `the span queue is full`, `spans are open at the same time` | see [traces.md](references/traces.md#sending) |
| `spans are not sent, because the client has no` `traces` | the program uses `posthog.Traces` or `capture_span`, and the config has no `traces: .Some(posthog.TracesConfig {})` |
| `shutdown_timeout`, `shutdown_outage` | PostHog could not be reached before the program ended |
| `the feature flags request failed` | flags read as missing: see [feature-flags.md](references/feature-flags.md) |

In code these are `posthog.LossReason` values, such as `.Http { status: 401 }`, with `code()` for the name above and `hint()` for the fix.
