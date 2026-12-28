# bloody-posthog

> 🎄 A Christmas proof of concept. It is not production ready.

A PostHog SDK for [Blood](https://github.com/anomalyco/blood). It captures analytics events through capture v1 (`POST /i/v1/analytics/events`), evaluates feature flags (`POST /flags/?v=4`) and reports errors and crashes to error tracking. It has no local flag evaluation or AI capture.

## Coding agents

[`skills/posthog`](skills/posthog/SKILL.md) teaches a coding agent to use this SDK: analytics, feature flags and error tracking on every platform, with their limits. Copy the folder to where your agent reads skills, such as `.claude/skills/posthog`.

## Install

Blood installs packages from Git. Add the SDK to `package.blood`, then run `blood pkg lock`:

```blood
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
```

The capabilities are what sending over HTTPS needs, and `allow_ffi` lets the SDK read stack traces through the operating system. Blood asks you to approve both. In a workspace, `grants` go in `workspace.blood`. The SDK is tested with Blood 0.0.25.

## Use

```blood
namespace app

pub fn main() {
    provide { posthog.Live } {
        let client = posthog.Client.new(std.sys.Env.var("POSTHOG_PROJECT_TOKEN") ?? "")
        defer client.shutdown()
        let _ = client.capture(
            posthog.Event.new("user-1", "Signed Up").with("plan", "pro").with("seats", 3u64)
        )
    }
}
```

- `capture` queues the event and returns its uuid, or `None` when it was not accepted. It never fails.
- `flush` sends the queue and waits for the result. `shutdown` does the same within `shutdown_timeout_ms` and releases the client. The compiler refuses a program that can skip `shutdown`.
- Functions that capture declare `needs { posthog.Services }`. `posthog.Live` gives `main` the network, clock and other machine access the SDK uses; Blood requires that line.

The capture that fills the queue to `flush_at` sends it before returning. During an outage that takes until the retries of one batch run out: about a minute with the default settings when requests time out, and up to two and a half when PostHog also asks for long waits with `Retry-After`. The flush then stops. That batch is lost, and the other events stay queued. Captures do not try again for 30 seconds, or for the time in `Retry-After` if that is shorter. `flush` always tries.

To keep captures off the network, run your program inside `with_background_flush`, which also flushes every `flush_interval_ms`:

```blood
client.with_background_flush() {
    run_server(client)
}
```

It ends with a last flush, unless an outage stopped one just before, and cancels it after `shutdown_timeout_ms`. Events that were not sent stay queued for `shutdown`.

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

The project token is the only required argument. An empty token or a personal API key (`phx_`) gives a client that sends nothing. Everything else is optional:

```blood
let client = posthog.Client.new(token, host: "https://eu.i.posthog.com", flush_at: 20)
```

| Field | Default | |
| --- | --- | --- |
| `host` | `https://us.i.posthog.com` | for EU projects, `https://eu.i.posthog.com` |
| `flush_at` | 100 | |
| `flush_interval_ms` | 5000 | only inside `with_background_flush` |
| `max_batch_size` | 100 | a request also stays under 5 MiB, unless one event is larger |
| `max_queue_size` | 10000 | new events are dropped beyond it |
| `request_capture_max_retries` | 3 | at most 10 |
| `request_capture_timeout_ms` | 15000 | `0` for none, see below |
| `shutdown_timeout_ms` | 30000 | for `shutdown`, and again for the end of `with_background_flush` |
| `request_flags_max_retries` | 1 | at most 10 |
| `request_flags_timeout_ms` | 3000 | for each attempt |
| `compression` | `.Gzip` | or `.None`, for events only |
| `disable_geoip` | `true` | |
| `defaults` | none | see [Default properties](#default-properties) |
| `disabled` | `false` | for tests |

Keep a request timeout when you use an HTTP client of your own. If that client flushes the same `Client` from another task and waits for it, the flush gives up once the request is past its timeout. With `request_capture_timeout_ms: 0` it cannot tell a slow request from a stuck one, and `flush` waits forever.

`POSTHOG_RELEASE_ID`, when set, is sent as `$release_id`.

PostHog can limit a flag to servers or to clients. The SDK asks for server flags, or for client flags in a browser. Set `POSTHOG_RUNTIME=client` for a program that runs on a person's own device, such as a desktop app.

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

- `evaluate_flags` sends one request and waits for it. It never fails: if the request does, every flag reads as missing.
- `get_flag` gives the value, or `None` for a flag that was not evaluated. `get_flag_payload` gives the payload as a `std.json.Value`.
- Inside `with_background_flush`, evaluate the flags in the block that reads them. Blood refuses a block that uses flags from outside it.
- `with_flags` puts the values on an event as `$feature/<key>`. To attach fewer, pass `flags.only(["new-checkout"])` or `flags.only_accessed()`.

`is_enabled` and `get_flag` never wait for the network. They queue a `$feature_flag_called` event, once per person, flag and value. When an experiment assigned the value they also queue `$experiment_exposure`. Without `with_background_flush`, a full queue is sent by the next `capture` or `evaluate_flags`. For a read that should not count, pass `send_feature_flag_events: false`:

```blood
flags.is_enabled("new-checkout", send_feature_flag_events: false)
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
    checkout(cart)?
} catch {
    e => {
        let _ = client.capture_exception(e, "user-1")
    },
}
```

The error needs `Show`: `@derive(Show)` gives its name and fields. The stack trace is that of the `capture_exception` call, because a Blood failure does not record where it began, so capture close to the source. Without the distinct id, the event has no person.

For more context, build the event yourself:

```blood
let _ = client.capture(posthog.Event.exception(e).with_distinct_id("user-1").with("cart_size", 3u64))
```

It takes every event method, and `with_exception_level`, `with_exception_type` and `with_fingerprint`, which groups it with others of the same fingerprint.

### Logs

`posthog.Log` wraps the `std.Log` your program already has. Every record still reaches it, and:

- `std.Log.error` also captures an exception, with the stack trace of the call.
- `info` and `warn` records become the steps that led to the client's next exceptions, whether logged or captured with `capture_exception`. The newest 32 KiB are kept. The report of a crash has no steps.

A layer can only borrow the client from a function that takes it, so provide it in one:

```blood
pub fn main() {
    provide { posthog.Live, std.Log.Null, log.Stderr(.{}) } {
        let client = posthog.Client.new(std.sys.Env.var("POSTHOG_PROJECT_TOKEN") ?? "")
        defer client.shutdown()
        run_app(client)
    }
}

fn run_app(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Log(client) } {
        std.Log.info("checkout started", [.Uint("items", 3)])
        std.Log.error("payment failed", [.Str("order", "o-7")])
    }
}
```

`log.Stderr` is from Blood's own `log` package. Without a log of your own, `std.Log.Null` is enough.

The fields of an error become properties of its event, and its target becomes `log_target`. Fields whose name starts with `$` are left out. Keep the message constant and put what varies in fields, so that PostHog groups the errors. What your own `Reporter` or HTTP client logs while the SDK runs it is not captured, unless it logs from a task it started. Logging never waits for the network: the event goes out with the next `capture` or `flush`, or from `with_background_flush`.

**Log text and fields are sent to PostHog and can hold sensitive data.** Remove it in a [`BeforeSend`](#change-or-drop-events) layer, provided in `main` around `run_app`:

```blood
layer HideLogs: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> {
        .Some(event.without("$$exception_steps").without("order"))
    }
}
```

The steps are a list of objects with `$message`, `$timestamp`, `$level`, the target as `$type`, and the fields. The text of an error is the `value` in `$exception_list`.

### Crashes

A trap (an index out of bounds, an integer overflow, a failed `assert`) or a segfault ends the program at once, so nothing inside it can report that. Run the program under `supervise` instead:

```blood
pub fn main() -> u8 {
    provide { posthog.Live } {
        let token = std.sys.Env.var("POSTHOG_PROJECT_TOKEN") ?? ""
        posthog.supervise(token) {
            run_app(token)
            0
        }
    }
}
```

`supervise` starts a second copy of the program, which runs the block. The first copy waits, and when the second ends in a trap, a crash or a failure that nothing caught, reports it as a fatal exception. Create the client for your own events inside the block.

- The exit status stays the same: 101 for a trap, 128 plus the signal for a crash, otherwise that of the block.
- The program's stderr passes through the first copy, so it is a pipe and not a terminal. `SIGTERM`, `SIGHUP`, `SIGUSR1` and `SIGUSR2` are passed on.
- The report does not know which user was affected. Put what you do know in `defaults`: `posthog.supervise(token, defaults: ...) { ... }`.
- `SIGKILL`, which an out-of-memory kill uses, is not reported.

#### Without changing the program

`posthog-supervise` does the same for any Blood program. Build it once from a checkout of this repository, then put it in front of the command:

```sh
blood build posthog_supervise.main --release -o posthog-supervise

POSTHOG_PROJECT_TOKEN=phc_... POSTHOG_HOST=https://eu.i.posthog.com ./posthog-supervise ./app --port 8080
```

- Statuses, output and signals pass through as above. A missing token or a failed report changes nothing for the program.
- The status is 2 without a program to run, 127 when the program is not found and 126 when it cannot be run.
- Stack traces show what the program prints itself: the function, file and line of a trap and, in a program built with `--symbols`, the functions that led to it. Uploaded symbols are not used. Reports carry the program's file name as `program`, and not its arguments or environment. As with `supervise`, the program does not get your `BLOOD_BACKTRACE` setting.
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

Stack traces work on macOS and on Linux with glibc.

### Error tracking on Windows

Only error tracking is limited on Windows:

- Caught errors are reported with their type and message, but without a stack trace. Blood writes Windows debug symbols as PDB files, which PostHog cannot read yet.
- `supervise` runs the block without supervising it, so traps, crashes and uncaught failures are not reported. `posthog-supervise` likewise only runs the program, with its environment as it is.

### Default properties

`defaults` go on every event of a client:

```blood
let client = posthog.Client.new(
    token,
    defaults: posthog.Defaults.new().with("region", "eu").with_option("process_person_profile", false),
)
```

An event's own value wins, `null` included. `$set`, `$set_once`, `$groups` and `$group_set` merge member by member. A default for `process_person_profile` does not reach `$identify` and the other events listed above, because PostHog would ignore them.

### Change or drop events

Write a `posthog.BeforeSend` layer and provide it inside `posthog.Live`:

```blood
layer Redact: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> {
        if event.name() == "Internal" { return .None }
        .Some(event.without("email"))
    }
}

pub fn main() {
    provide { posthog.Live } {
        provide { Redact } {
            // create the client here
        }
    }
}
```

The hook sees the event with the defaults and the SDK's properties filled in, and nothing is added after it. It runs inside `capture`, which returns `None` for an event the hook drops. Read an event with `name`, `distinct_id`, `property` and `option`. Change it with `with_name`, `with_distinct_id`, `without`, `without_option` and the methods above. Change settings through `with_option`: a legacy property such as `$process_person_profile` does not replace an option that is already set. A hook that renames an event to `$identify` or a similar one must set `process_person_profile` itself.

### Lost events and failed flag requests

The SDK writes one line to stderr when events are lost, without event content, and one when a flags request fails. To handle these in code, write a `posthog.Reporter` layer and provide it inside `posthog.Live`, like a `BeforeSend` layer. `lost` receives each event's uuid, name and reason, such as `http_401` or PostHog's own `invalid_options`. Events that `shutdown` could not send have the reason `shutdown_timeout`, `shutdown_outage` when it stopped because PostHog could not be reached, or `shutdown_cancelled` when its task was cancelled. `shutdown` does not start a wait that would pass its timeout. `warn` receives everything else as text: a failed flags request, a full queue, or a token that disables the client. A failed flags request loses no events: its flags read as missing, and the reads say why in `$feature_flag_error`.

The queue is in memory. A process that traps or is killed loses it.

## WebAssembly

Events, feature flags and caught errors also work in Blood programs compiled to WebAssembly, in browsers and in JavaScript runtimes such as Node. Add `posthog.web` next to `posthog` in `deps`:

```blood
Dep {
    name: "posthog.web"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.6.3", path: "web" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    allow_ffi: true
}
```

The `grants` stay as they are.

Provide `posthog.web.Live` instead of `posthog.Live`. The rest of the API is the same:

```blood
@export("checkout")
pub fn checkout(token: [u8], user: [u8]) {
    provide { posthog.web.Live } {
        let client = posthog.Client.new(std.text.from_utf8_lossy(token), disable_geoip: false)
        defer client.shutdown()
        let _ = client.capture(posthog.Event.new(std.text.from_utf8_lossy(user), "Checked Out"))
    }
}
```

The export has to be named in your `package.blood` too: `ffi: Ffi { symbols: ["checkout"] }`.

Build it with Clang and `wasm-ld` from LLVM 18 or later:

```sh
blood build app --release --emit cdylib --target wasm32-unknown-unknown -o app.wasm
```

Then load it with one of the two files in [`web`](web), copied next to the result:

Take the files from the same version as the package.

| File | Runs in | Needs |
| --- | --- | --- |
| `posthog-async.js`, with `posthog.js` beside it | browser pages, Node 24 or later, Bun, Deno, Cloudflare Workers | [JSPI](https://github.com/WebAssembly/js-promise-integration), which lets WebAssembly wait for a promise. Check for `WebAssembly.Suspending` |
| `posthog.js` alone | a browser's [Web Worker](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API) | nothing else, so it also works in browsers without JSPI |

With `posthog-async.js`, exported functions that use the SDK return a promise:

```js
import { posthogAsync } from "./posthog-async.js";

let app;
const posthog = posthogAsync(() => app.memory);
app = (await WebAssembly.instantiate(module, { env: posthog.imports })).exports;
const checkout = posthog.wrap(app.checkout);
await checkout(/* ... */);
```

- Wrap every export that uses the SDK, all with the same `posthogAsync`. Wrapped calls of one instance run one at a time, so a slow request holds up the next. On a server, create an instance for each request.

With `posthog.js`, call the exports directly, from a worker. [`example/web`](example/web) is a complete example.

```js
let app;
app = (await WebAssembly.instantiate(module, { env: posthogImports(() => app.memory) })).exports;
```

Some things differ from other platforms:

- Nothing is sent in the background. `with_background_flush` sends when the queue is full and when its block ends, not every `flush_interval_ms`. Call `flush` before the page or program can close: events still in the queue are lost.
- Redirects are followed only within the same origin, except that a browser hides them from a page, where they fail, and follows them anywhere for a worker.
- In a browser, set `disable_geoip: false` to look up the location, since requests come from the user's own address.
- PostHog treats headless Chrome as a bot and gives it no feature flags, which matters for browser tests.
- Caught errors have a type and a message, but no stack trace: Blood writes no line numbers into WebAssembly files, and PostHog cannot read WebAssembly symbols. `supervise` is not available.
- Programs built for WASI do not work, because Blood gives them no network.

## Develop

```sh
blood check && blood lint && blood test
scripts/test-package.sh # installs the SDK from a Git tag, as a user does
```

`supervise` is tested with real processes that crash:

```sh
blood build supervised.main --release --symbols -o supervised
blood build posthog_supervise.main -o posthog-supervise
node scripts/test-supervise.mjs ./supervised ./posthog-supervise
```

The WebAssembly tests need Clang, `wasm-ld` and something to run in, listed in `scripts/test-web.mjs`:

```sh
blood build webcases --release --emit cdylib --target wasm32-unknown-unknown -o cases.wasm
node scripts/test-web.mjs cases.wasm worker "$(command -v google-chrome)" # or Firefox
node scripts/test-web.mjs cases.wasm cli node
```

`compliance` is the adapter for the [SDK test harness](https://github.com/PostHog/posthog-sdk-test-harness):

```sh
PORT=8080 blood run compliance.main
# in a checkout of posthog-sdk-test-harness
uv run posthog-test-harness run --adapter-url http://localhost:8080 --mock-url http://127.0.0.1:8081 --sdk-type server
```

### Release

Blood installs the SDK from the tag. The GitHub release has the notes from [CHANGELOG.md](CHANGELOG.md).

1. Pick the version. Raise the patch number for fixes and the minor number for features. While the version starts with `0`, a breaking change raises the minor number too.
2. Replace the old version everywhere it appears: `posthog/package.blood`, `web/package.blood`, `LIB_VERSION` in `posthog/config.blood`, this README and `skills/posthog`. `git grep -F 0.6.3` lists every place.
3. Describe the changes for users in `CHANGELOG.md`, under `## 0.6.3 - <date>`.
4. Run `scripts/test-package.sh`. It fails when one of them does not match, and installs the SDK from a local tag. CI runs it too.
5. Commit, get the change on `main` and wait for CI to pass.
6. Tag that commit: `git tag v0.6.3 && git push origin v0.6.3`. Do this right after step 5, because the README on `main` already installs the new tag.
7. Publish the release: `scripts/changelog.sh 0.6.3 | gh release create v0.6.3 --verify-tag --title v0.6.3 --notes-file -`.

Never move a tag that was pushed. Fix a mistake in the next patch version.

## License

[MIT](LICENSE)
