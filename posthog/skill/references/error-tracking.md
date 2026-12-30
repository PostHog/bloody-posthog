# Error tracking

Blood has no exceptions, and nothing is captured automatically. There are three sources, each set up on its own:

| What | How | Where |
|---|---|---|
| A failure you catch | `capture_exception` | everywhere |
| Its stack trace | the `posthog.native` package | macOS and Linux |
| A trap, segfault or uncaught failure | `supervise`, with the `posthog.native` package | macOS, Linux and Windows |
| A kill because memory ran out | the same | Linux |
| `std.Log.error` | the `posthog.LogExceptions` layer | everywhere |

## Stack traces and crashes need `posthog.native`

With `posthog.Live`, a caught error has its type and message, and `supervise` does not compile (`service_wiring`: needs `posthog.Environment`). Reading the stack and reporting a crash call into the operating system, so they are in a second package that needs `allow_ffi`. Ask the user before adding it. Next to `posthog` in `deps`, at the same tag:

```blood
Dep {
    name: "posthog.native"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.12.0", path: "native" }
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
- Inside a `std.Log` span of the `posthog.Traces`, `posthog.Logs` or `posthog.LogExceptions` layer it has the span's `$trace_id` and `$span_id`. For the trace of a request: [tracing-headers.md](tracing-headers.md).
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
- The report has no person and no log steps. Put what is true for the whole program in `defaults`.
- On Linux with control groups v2, a kill because memory ran out is reported as `OutOfMemory`, without a stack trace. Other `SIGKILL`s are not reported, unless another process of the same control group ran out of memory in about the ten seconds before.
- **Kubernetes kills the whole container by default, the first copy too, so nothing is reported.** The kubelet setting `singleProcessOOMKill: true` changes that. systemd's `OOMPolicy=kill` does the same as Kubernetes, but is not its default.
- The program's stderr is a pipe, so tools that check for a terminal turn colors off. `BLOOD_BACKTRACE` is removed.
- On Windows a crash is an exception such as `EXCEPTION_ACCESS_VIOLATION`, with the status 101. Ending the first copy ends the second too.
- Do not call it on WebAssembly.

To report crashes of a program you cannot change, build `posthog-supervise` from a checkout of the SDK and put it in front:

```sh
blood build posthog_supervise.main --release -o posthog-supervise
POSTHOG_PROJECT_TOKEN=phc_... POSTHOG_HOST=https://eu.i.posthog.com ./posthog-supervise ./app --port 8080
```

It reads `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST`. It does not use uploaded symbols.

## Exceptions from `std.Log`

```blood
pub fn main() {
    provide { posthog.Live, std.Log.Null } {
        posthog.run(posthog.Client.new()) { client => run_app(client) }
    }
}

fn run_app(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.LogExceptions(client) } {
        std.Log.info("checkout started", [.Uint("items", 3)])
        std.Log.error("payment failed", [.Str("order", "o-7")])
    }
}
```

`std.Log.Null` prints nothing. Use the program's own log layer in its place to keep its output.

- `std.Log.error` captures an exception. `info` and `warn` become steps on the client's next exceptions. `debug` and `trace` are not sent. This is not PostHog's Logs product, for which there is `posthog.Logs`: [logs.md](logs.md).
- Provide `posthog.LogExceptions(client)` in a function that **takes** the client, not in the one that creates it. Blood refuses the latter (`layer_captures_borrow`).
- These exceptions have **no person**. For one, use `capture_exception`.
- Do not both log an error with `std.Log.error` and `capture_exception` it: that is two exceptions.
- Keep the message constant and put what varies in fields, or every message becomes an issue of its own.
- Steps belong to the client, not to a request: on a server, steps of other requests show up too. They stay for later exceptions, and the newest 32 KiB are kept.
- **Log text and fields are sent to PostHog.** Remove sensitive ones in a `BeforeSend` layer: `event.without("$$exception_steps").without("order")`.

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
- All of it needs `posthog.native.Live`.
- Without `--symbols`, caught errors on Linux have no stack trace at all.
- On Linux, `strip` only after uploading.
- `--include-source` uploads your source code. Ask the user first.
- Stack traces work on macOS and Linux. For Alpine and other musl systems, build with `--target x86_64-unknown-linux-musl` or `--target aarch64-unknown-linux-musl`.
- Caught errors on Windows and WebAssembly have the type and message only. Crash reports on Windows have the functions that the program itself can name. Uploading symbols of either does not help.
