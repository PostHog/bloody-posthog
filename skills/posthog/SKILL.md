---
name: posthog
description: Add PostHog to a Blood program with the `posthog` package (bloody-posthog) - product analytics events, feature flags, error tracking, crash reports and logs on macOS, Linux, Windows and WebAssembly. Use when a task touches `.blood` code that imports `posthog` or `posthog.web`, or asks to capture events, identify people, check flags or experiments, or report errors, traps or crashes from Blood.
---

# PostHog for Blood

Written for SDK `v0.6.3` and Blood `0.0.25`. The SDK is a proof of concept, not production ready: say so before adding it to a production program.

Do not carry over APIs from PostHog's other SDKs. There is no global client, `posthog.init`, `client.identify(..)` or `client.is_feature_enabled(..)`. If a method is not in this skill, look it up with `blood map --sig 'posthog.*'` before using it.

## Read next

| Task | Read |
|---|---|
| Events, people, groups, batching, `BeforeSend` | [product-analytics.md](references/product-analytics.md) |
| Flags, variants, payloads, experiments | [feature-flags.md](references/feature-flags.md) |
| Caught errors, crashes, logs, stack traces | [error-tracking.md](references/error-tracking.md) |
| Windows, browsers, Node, Bun, Deno, Cloudflare Workers | [platforms.md](references/platforms.md) |
| A whole program with tests | [examples/native](examples/native) |
| A whole WebAssembly module and its loader | [examples/web](examples/web) |

## What works where

| | macOS | Linux (glibc) | Windows | WebAssembly (browser, Node 24+, Bun, Deno, Workers) |
|---|---|---|---|---|
| Events | yes | yes | yes | yes |
| Feature flags | yes | yes | yes | yes |
| Caught errors | yes | yes | yes | yes |
| Their stack traces | yes | with `--symbols` | no | no |
| Crash reports (`supervise`) | yes | yes | no, runs the block unsupervised | no |
| Sending in the background | yes | yes | yes | no, sends when the queue is full and at the end |
| Provide | `posthog.Live` | `posthog.Live` | `posthog.Live` | `posthog.web.Live` |

WASI is not supported: Blood gives it no network.

**Not in the SDK on any platform:** local flag evaluation, flag bootstrapping or overrides, autocapture, pageviews, sessions, session replay, surveys, AI capture, a stored or generated anonymous id, and a queue on disk. Do not invent an API for these. Tell the user.

## Install

In `package.blood`, then run `blood pkg lock`:

```blood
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
```

- In a workspace, `grants` go in `workspace.blood`.
- Blood allows one `Grant` per target. If the program already depends on `http`, drop the four above and use `http`'s own, as in [examples/native/package.blood](examples/native/package.blood).
- The `caps` and `allow_ffi` need the user's approval. Do not trim them: HTTPS and stack traces need them.
- WebAssembly needs a second package: [platforms.md](references/platforms.md).

## Start here

```blood
namespace app

pub fn main() {
    provide { posthog.Live } {
        let client = posthog.Client.new(
            std.sys.Env.var("POSTHOG_PROJECT_TOKEN") ?? "",
            host: "https://us.i.posthog.com",
        )
        defer client.shutdown()
        client.with_background_flush() { serve(client) }
    }
}

fn serve(client: posthog.Client) needs { posthog.Services } {
    let _ = client.capture(posthog.Event.new("user-1", "Signed Up").with("plan", "pro").with("seats", 3u64))
}
```

## Rules

1. **Token:** use the project token (`phc_...`). A blank token or a personal API key (`phx_...`) gives a client that sends nothing, with one line on stderr.
2. **Host:** the default is US. EU projects need `host: "https://eu.i.posthog.com"` on **every** `Client.new` and `supervise`. The SDK does not read `POSTHOG_HOST` itself.
3. **One client per program**, passed by reference. Do not make one per request: it sends at once, and forgets which flag reads it reported.
4. **Always `defer client.shutdown()`** right after `Client.new`. The compiler refuses a program that can skip it. A trap or a kill still loses the queue, which is only in memory.
5. **Long-running native programs use `with_background_flush`.** Without it, the capture that reaches `flush_at` waits for the network, up to minutes in an outage, and a quiet program sends nothing until then.
6. **Pass the distinct id every time.** The client remembers no person. Never use one shared id, such as `"server"`, for different people.
7. **Failures do not surface as Blood failures.** `capture` returns `None`, flags read as missing, and the reason goes to stderr or your `Reporter`. Always write a safe default for a missing flag.
8. **Do not send secrets or personal data** in properties, errors or log fields. Remove what slips through in a `BeforeSend` layer.

## Compiler errors to expect

| Error | Fix |
|---|---|
| `unbound_name` on `"$session_id"` | `$` interpolates: write `"$$session_id"`, also in `event.name() == "$$exception"` |
| `untyped_literal` in `.with("seats", 3)` | give it a type: `3u64`, `1.5f64` |
| `trait_impl`: no `std.Json` for `[str; 2]` | bind it first: `let tags: Vec<str> = ["a", "b"]` |
| `type_mismatch` on a bare `client.capture(..)` | `let _ = client.capture(..)` |
| `service_wiring` | add `needs { posthog.Services }`. `with_background_flush` also needs `std.tasks.Tasks`, `Client.new` needs `std.sys.Env`, `supervise` needs `posthog.SupervisorServices` |
| `linear_not_consumed` on `client` | `defer client.shutdown()` |
| `block_expand` with flags in `with_background_flush` | evaluate the flags inside the block, or in a function it calls |
| `trait_impl`: no `std.Show` for an error | `@derive(Show)` on the error type |
| `type_mismatch` on `catch { e => .. }` | several error types need an arm each |
| `ambiguous_provider` | provide your own `BeforeSend` or `Reporter` layer in a second `provide` inside `posthog.Live` |
| `layer_captures_borrow` on `posthog.Log(client)` | provide it in a function that takes the client |

## Config

`posthog.Client.new(token, host: .., flush_at: ..)`. `supervise` takes the same fields.

| Field | Default | |
|---|---|---|
| `host` | `https://us.i.posthog.com` | |
| `flush_at` | 100 | queued events that trigger a send |
| `flush_interval_ms` | 5000 | only inside `with_background_flush`, and not on WebAssembly |
| `max_batch_size` | 100 | |
| `max_queue_size` | 10000 | new events are dropped beyond it |
| `request_capture_max_retries` | 3 | at most 10 |
| `request_capture_timeout_ms` | 15000 | for each attempt |
| `shutdown_timeout_ms` | 30000 | for `shutdown`, and again for the end of `with_background_flush` |
| `request_flags_max_retries` | 1 | at most 10 |
| `request_flags_timeout_ms` | 3000 | for each attempt |
| `compression` | `.Gzip` | or `.None` |
| `disable_geoip` | `true` | `false` in a browser or an app on the person's device |
| `defaults` | none | `posthog.Defaults` for every event |
| `disabled` | `false` | sends nothing, for tests |

Environment variables the SDK reads itself, on native platforms only:

- `POSTHOG_RELEASE_ID` is sent as `$release_id`.
- `POSTHOG_RUNTIME=client` is for programs on a person's own device, such as desktop apps. Without it, PostHog treats the program as a server and leaves out flags limited to clients. [platforms.md](references/platforms.md#macos-and-linux) sets it from code.

## Local or self-hosted PostHog

Native programs refuse `http://` and private addresses. Events are lost with `http_not_allowed` or `private_address_not_allowed`, and flags fail with `connection_error`. For development, add `http` as a dependency and allow them:

```blood
provide { posthog.Live } {
    provide { http.ClientFetch(http.ClientFetchConfig { allow_http: true, allow_private_ips: true }) } {
        run_app()
    }
}
```

Never ship this for a public host: the token and events would travel unencrypted.

## Tests

- `disabled: true` sends nothing. `capture` then returns `None` and every flag reads as missing.
- There is no way to force a flag's value. Pass the decision to your code as an argument, or stub the HTTP response, as in [examples/native/main_tests.blood](examples/native/main_tests.blood).
- Never use a real token in tests.

## Before you finish

1. `blood check && blood lint && blood test`.
2. Run the program once with a real token and look for lines starting with `posthog:` on stderr. Each names what was lost and why.
3. Check that the events show up in the project's activity view, with the right person.

| On stderr | Meaning |
|---|---|
| `no project token` | the variable is unset or blank |
| `http_401` | the token is wrong, or belongs to the other region: check `host` |
| `missing_event_name`, `missing_distinct_id`, `missing_group` | a blank name or id |
| `unserializable_property` | a property is not valid JSON or is nested deeper than 120 levels. The whole event is dropped |
| `the event queue is full` | an outage, or events come faster than they are sent |
| `shutdown_timeout`, `shutdown_outage` | PostHog could not be reached before the program ended |
| `the feature flags request failed` | flags read as missing: see [feature-flags.md](references/feature-flags.md) |
