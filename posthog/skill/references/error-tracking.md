# Error tracking

Blood has no exceptions, and nothing is captured automatically. There are three sources, each set up on its own:

| What | How | Where |
|---|---|---|
| A failure you catch | `capture_exception` | everywhere |
| Its stack trace | the `posthog.native` package | macOS and Linux |
| A trap, segfault or uncaught failure | `supervise`, with the `posthog.native` package | macOS, Linux and Windows |
| A kill because memory ran out | the same | Linux |
| `std.Log.error` | the `posthog.Request` layer around a request | everywhere |

## Stack traces and crashes need `posthog.native`

With `posthog.Live`, a caught error has its type and message, and `supervise` does not compile (`service_wiring`: needs `posthog.Environment`). Reading the stack and reporting a crash call into the operating system, so they are in a second package that needs `allow_ffi`. Ask the user before adding it. Next to `posthog` in `deps`, at the same tag:

```blood
Dep {
    name: "posthog.native"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.15.1", path: "native" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    allow_ffi: true
}
```

The `grants` stay the same. Run `blood pkg lock`, and provide `posthog.native.Live` **instead of** `posthog.Live` in `main`. Nothing else changes. [example-native.md](example-native.md) is a whole program with it.

## Caught errors

```blood
@derive(Copy, Show)
enum PayError { Declined { code: u32 } }

fn buy(client: posthog.Client, cart: Cart) needs { posthog.Services } {
    try { pay(cart)? } catch {
        e => { let _ = client.capture_exception(e, "user-1") },
    }
}
```

- The error needs `@derive(Show)`. Its name becomes the type and its text the message. All its fields are sent, so keep secrets out of them.
- With several error types, write an arm for each: `PayError.Declined { code } => ..`. A last `e` that covers more than one type cannot be printed.
- With `posthog.native.Live`, **the stack trace is that of the `capture_exception` call**, because a Blood failure does not record where it began. Capture close to the source, not in one handler at the top, or every error has the same stack.
- It returns a `posthog.Captured`, like `capture`.
- Inside a `std.Log` span of the `posthog.Request` layer it has the span's `$trace_id` and `$span_id`. For the trace of a request: [tracing-headers.md](tracing-headers.md).
- Capture an error once. Do not capture it and raise it again to a caller that captures it too.
- Without a distinct id the event has no person.
- Capturing does not handle the error: still return, fail or recover.

More context:

```blood
let _ = client.capture(
    posthog.Event.exception(e)
        .with_distinct_id("user-1")
        .with("cart_size", 3u64)
        .with_exception_level(.Warning)
)
```

`with_exception_type` replaces the type. `with_fingerprint` puts all errors with that fingerprint in one issue: use a constant, not text with ids in it. Build the event in the `catch`, because `Event.exception` takes the stack trace.

## Crashes

An index out of bounds, an integer overflow, a failed `assert` or a segfault ends the program at once, without running `defer`. Only another process can report it:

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

`supervise` starts a second copy of the program that runs the block. The first copy waits and reports how it ended.

- **Call it first in `main`.** Everything before it runs in both copies: opening a port, taking a lock or running a migration there happens twice.
- **Create your client inside the block.** `supervise` only makes one for the crash report, so give it the same token and `host`: here both read `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST`. With a token in code, pass it to both: `posthog.supervise(project_token: token, host: host)`.
- `main` returns `u8`, and the block's last value is the status. A trap gives 101, a crash 128 plus the signal.
- Events still queued in the program at the crash are lost. With `run` those are the last few seconds.
- By default the report has no person or steps. Put what is true for the whole program in `defaults`.
- On Linux with control groups v2, a kill because memory ran out is reported as `OutOfMemory`, without a stack trace. Other `SIGKILL`s are not reported, unless another process of the same control group ran out of memory in about the ten seconds before.
- **Kubernetes kills the whole container by default, the first copy too, so nothing is reported.** Two things change that: a container that runs as root with the capability `SYS_RESOURCE`, with which the first copy protects itself, or the kubelet setting `singleProcessOOMKill: true`. Ask the user before adding a capability. With systemd's `OOMPolicy=kill`, which is not its default, the report may be lost.
- On macOS and Linux the program's stderr is a terminal when that of the first copy is, and otherwise a pipe. On Windows it is always a pipe, so tools that check for a terminal turn colors off. `BLOOD_BACKTRACE` is removed.
- On Windows a crash is an exception such as `EXCEPTION_ACCESS_VIOLATION`, with the status 101. Ending the first copy ends the second too.
- Do not call it on WebAssembly.

For a **single-user process** on macOS or Linux only, `posthog.supervise_with_context() { crash => ... }` gives the block a `posthog.CrashContext`:

- `crash.set_user("user-1")` starts over with that distinct id and no steps. `crash.clear()` on logout forgets both; so does a blank id or one over 1024 UTF-8 bytes.
- `crash.add_step("Opened cart")` records a timestamped message, with or without a user. Blank or oversized messages are ignored. The newest 32 KiB go into `$exception_steps`.
- `posthog.CrashSteps(client, crash)` makes `std.Log` records of `info` and above steps too, with their fields. Its client needs `runtime: .Some(.Client)`; on a server client it records nothing and warns once. Each record writes the kept steps to the file, so keep those of a hot path at `debug`. Provide it inside `LogExceptions`, not in the same `provide`:

```blood
fn run_app(client: posthog.Client, crash: posthog.CrashContext) needs { posthog.Services, std.Log, std.sys.Fs } {
    provide { posthog.Request(client, .{}) } {
        provide { posthog.CrashSteps(client, crash) } { std.Log.info("opened cart") }
    }
}
```

- Never use it to identify a request: the context is process-wide. No client events are copied, and logs only by `CrashSteps`. Use only safe text and opaque ids. The supervisor's `BeforeSend` can still redact the report.
- Each update writes synchronously to a private file in `/tmp` unlinked before use. If setup fails, crashes are still reported without context. Helpers using the context need `std.sys.Fs`, and `add_step` also needs `std.sys.Clock`.

To report crashes of a program you cannot change, build `posthog-supervise` from a checkout of the SDK and put it in front:

```sh
blood build posthog_supervise.main --release -o posthog-supervise
POSTHOG_PROJECT_TOKEN=phc_... POSTHOG_HOST=https://eu.i.posthog.com ./posthog-supervise ./app --port 8080
```

It reads `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST`. Run the executable directly, not through a shell script. On macOS and Linux, [upload symbols](#readable-stack-traces) for that exact executable, not the wrapper. If the wrapper cannot identify the executable and its load address (for example, the process exits too soon or `/proc` is restricted), only the names and locations the program printed are available.

## Exceptions from `std.Log`

`posthog.Request` makes an exception of each `std.Log.error`, with the steps, the person and the trace of the request: [traces.md](traces.md#one-request). **On a server, provide it once per request**, not around the server loop. Without a person to name, it is `posthog.Request(client, .{})`:

```blood
pub fn main() {
    provide { posthog.Live, std.Log.Null } {
        posthog.run(posthog.Client.new()) { client => handle_request(client) }
    }
}

fn handle_request(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, .{}) } {
        std.Log.info("checkout started", [.Uint("items", 3)])
        std.Log.error("payment failed", [.Str("order", "o-7")])
    }
}
```

`std.Log.Null` prints nothing. Use the program's own log layer in its place to keep its output.

- **Give it a `provide` of its own.** In the same `provide` as another layer that it needs, Blood refuses it with `provider_cycle`, and the fix that the message names is not the one.
- The same layer sends the records to PostHog's Logs product: [logs.md](logs.md). For exceptions alone, set `logs: posthog.LogsConfig { layer_enabled: false }` in the config. `log_exceptions: false` leaves the exceptions and the steps out instead.
- `debug` and `trace` are not sent.
- Provide the layer in a function that **takes** the client, not in the one that creates it. Blood refuses the latter (`layer_captures_borrow`).
- With `.{}` these exceptions have **no person**. For one, name it: `posthog.Request(client, distinct_id: user_id.clone())`, or use `capture_exception`.
- Do not both log an error with `std.Log.error` and `capture_exception` it: that is two exceptions.
- Keep the message constant and put what varies in fields, or every message becomes an issue of its own.
- The layer shares the newest 32 KiB of `info` and `warn` records with the request's forked tasks. Logged errors, `capture_exception` and `capture(Event.exception(..))` get the steps so far unless the event supplies its own. Each request starts empty.
- In a single-user app (`runtime: .Some(.Client)`), steps last for the lifetime of the client, and one layer around the program is enough. On a server, one layer around all requests would mix their steps.
- **Log text and fields are sent to PostHog.** Remove fields by name with `posthog.Redact(["order"])`, also from the steps. For the text, write a `BeforeSend` layer: `event.without("$$exception_steps")`. Provide either outside `posthog.Request`.

## Readable stack traces

A trap shows its own function, file and line without setup. Everything else needs debug symbols, uploaded for **every build you release, before it runs**:

```sh
blood build app.main --release --symbols -o app

# macOS
hog error-tracking upload app.dSYM --include-source --release-name app --release-version 1.0.0
# Linux
hog error-tracking upload app --include-source --release-name app --release-version 1.0.0
```

- Release the exact binary that this command built. Building again, even from the same source, needs another upload.
- In your own code, provide `posthog.native.Live`. A program run by `posthog-supervise` does not need the SDK.
- Without `--symbols`, caught errors on Linux have no stack trace at all.
- On Linux, `strip` only after uploading.
- `--include-source` uploads your source code. Ask the user first.
- Stack traces work on macOS and Linux. For Alpine and other musl systems, build with `--target x86_64-unknown-linux-musl` or `--target aarch64-unknown-linux-musl`.
- Caught errors on Windows and WebAssembly have the type and message only. Crash reports on Windows have the functions that the program itself can name. Uploading symbols of either does not help.

## Check that it works

An exception is an event with the name `$exception`, so the lines of `POSTHOG_DEBUG=1` are those of an event:

```
posthog: debug: queued "$exception" as 0199c3e8-4c7b-7e2e-9f21-2b6d5a1c9e00
posthog: debug: POST https://us.i.posthog.com/i/v1/analytics/events: 200 for 1 event(s), attempt 1
```

- In a test, read it with `posthog.Test.events_named("$$exception")`: [example-native.md](example-native.md) has one.
- To see a crash report, end the program on purpose once, with an `assert false` inside `supervise`. The report is sent by the first copy of the program, after the second one ended.
- With the PostHog MCP server or the `ph` CLI, query the project for the `$exception` event by its uuid. Check `$exception_list` for the type, the message and the frames. For frames without a function or a line, see [Readable stack traces](#readable-stack-traces).
- Without either tool, ask the user to open error tracking in PostHog.
