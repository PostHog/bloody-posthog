# Logs

Structured log records for [PostHog Logs](https://posthog.com/docs/logs). Logs say what the program did (requests, retries, timeouts), events what a person did. Do not send the same thing as both.

| What | How |
|---|---|
| A record about a request | `client.logger(distinct_id: ..)`, then `logger.info(..)` |
| A record with nested values, or a trace by its ids | `client.capture_log(posthog.LogRecord.new(..))` |
| Everything a request logs with `std.Log`, with its person, spans and exceptions | the `posthog.Request(client, tracing)` layer: [traces.md](traces.md#one-request) |
| The same outside of a request | `posthog.Request(client, .{})` |
| Lines printed to stdout and stderr | the `posthog.LogsStdio(client, .{})` layer |

`posthog.Request` also makes an exception of each `std.Log.error`: [error-tracking.md](error-tracking.md#exceptions-from-stdlog). `log_exceptions: false` in the config leaves that out, and `logs: posthog.LogsConfig { layer_enabled: false }` the log records.

## Logger

```blood
let logger = client.logger(distinct_id: "user-1", session_id: "0199c3e8-4c7b-7e2e-9f21-2b6d5a1c9e00")
logger.info("checkout started", [.Uint("items", 3)])
logger.error("payment failed", [.Str("order", "o-7")])
```

- `trace`, `debug`, `info`, `warn`, `error`, `fatal`, each with a text and optional `std.log.Field`s: `.Str`, `.Int`, `.Uint`, `.Float`, `.Bool`.
- Each returns a `posthog.LogCaptured`, as `capture_log` does: `.Queued`, `.Disabled`, `.Blank`, `.Dropped` (by `BeforeSend`) or `.RateLimited`. `is_queued()` is the short form. Where the call is the last line of a block, write `let _ = logger.info(..)`.
- For the flags and the trace of the request: `client.logger(distinct_id: id, flags: flags.enabled_keys(), trace: .Some(span))`.
- The settings are those of a `posthog.LoggerContext`, which can be passed whole: `client.logger(posthog.LoggerContext { distinct_id: id })`.
- Make one for each request. Without a person: `client.logger()`.
- `session_id` is what `posthog.get_session_id()` gives in the browser, sent along with the request. It links the record to the session replay.
- Keep the text constant and put what varies in fields. One record with many fields for each request beats many small ones.

## `capture_log`

```blood
client.capture_log(
    posthog.LogRecord.new("payment failed")
        .with_level(.Error)
        .with("amount", 4999u64)
        .with_distinct_id("user-1")
        .with_flags(flags.only_accessed())
)
```

- The level is `.Info` without `with_level`. A blank text is not sent.
- `with` takes any `std.Json` value, and leaves the attribute out for `null`.
- For a float that may be NaN or infinite, use `with_float` on a record or `LogAttributes`, or a `.Float` field with `with_fields` or the logger. Finite values stay numbers; the others arrive as `NaN`, `Infinity` or `-Infinity` strings.
- In a list, map or struct, use `posthog.log_float(x)` before JSON encoding, for example `.with("values", [posthog.log_float(x) for x in samples])`. It returns a `std.json.Value` and takes an `f64` (for an `f32`, use `x.to_f64()`). Without conversion, `with` sends `[Unserializable]` for a non-finite float passed directly and leaves it out inside a container.
- `with_trace(span)` takes a `std.log.SpanContext`, for example the `trace` that `posthog.TracingContext.read` found in a request: [tracing-headers.md](tracing-headers.md). `with_trace_id` and `with_span_id` take 32 and 16 hexadecimal digits: PostHog clears ids of another length.
- Attributes set with `with` win over what `with_distinct_id`, `with_session_id` and `with_flags` set.

## `std.Log`

```blood
pub fn main() {
    provide { posthog.Live, std.Log.Null } {
        let logs = posthog.LogsConfig { service_name: "checkout", environment: "production" }
        posthog.run(posthog.Client.new(logs: logs)) { client => run_app(client) }
    }
}

fn run_app(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, .{}) } {
        std.Log.info("checkout started", [.Uint("items", 3)])
    }
}
```

- `std.Log.Null` prints nothing. Use the program's own log layer in its place to keep its output.
- Provide the layer in a function that **takes** the client. Blood refuses it where the client is created (`layer_captures_borrow`).
- It sends `info` and above. `layer_min_level: .Debug` sends more.
- Text printed straight to stdout or stderr is not captured by this layer: see [below](#stdout-and-stderr).
- With `.{}` its records have no person. Around the code of one request, provide `posthog.Request(client, distinct_id: user_id.clone())`, also inside this one. It takes `session_id` and `trace` too, and covers forked tasks. A record that has the field `posthogDistinctId` keeps its own.
- A target becomes `log_target`.
- A record inside `std.Log.with_span` has the span's trace. With `traces` in the config the spans are sent too: [traces.md](traces.md). A `.Debug` or `.Trace` span counts only when `layer_min_level` or the log underneath wants that level. `std.Log.with_span` alone covers the current task only.
- A forked task is in the first open span of the request. To name another one, open the span with `std.Log.span` and provide `posthog.LogSpan` around the forks, inside `posthog.Request`. A span opened inside takes precedence until it ends. An explicit context wins over either.
- **Use it with `run` or `with_background_flush`.** Without, its records wait for `flush` or `shutdown`.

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

## Stdout and stderr

```blood
fn run_printing_app(client: posthog.Client) needs { posthog.Services, std.sys.Stdio } {
    provide { posthog.LogsStdio(client, .{ stdout: .None, stderr: .Some(.Warn) }) } {
        std.sys.Stdio.eprintln("cache is cold")
    }
}
```

- Prefer `std.Log` or a logger for new code: printed lines have no fields, person or trace. Use this layer for output that already exists.
- Everything is still printed. Each line that is not blank is a record, with `stdout` or `stderr` as the attribute `log.iostream`.
- The second argument is a `posthog.StdioLogs`, with the level of `stdout` and of `stderr`. `.{}` sends both streams as `.Info`. `.None` leaves a stream out: do that with stdout when the program's output is data.
- A line is sent once it ends, or at `shutdown`. One over 64 KiB becomes several records.
- What a log such as `log.Stderr` prints for a record that `posthog.Request` sends does not arrive twice. Only a log that prints from a task of its own has to be **outside** this layer.
- **Not captured:** child processes, C code, `dbg` and the message of a trap, which do not go through `std.sys.Stdio`. They need a collector outside the program.
- Use it with `run` or `with_background_flush`, as `posthog.Request`.

## Config

`posthog.Client.new(project_token: token, logs: posthog.LogsConfig { .. })`:

| Field | Default | |
|---|---|---|
| `service_name` | `OTEL_SERVICE_NAME`, then `unknown_service` | always set it: PostHog groups logs by it. The first record without a name is a warning |
| `service_version`, `environment` | none | |
| `resource_attributes` | none | `posthog.LogAttributes.new().with("region", "eu")` |
| `layer_enabled` | `true` | `false`: the `posthog.Request` layer sends no `std.Log` records. A logger and `capture_log` still send |
| `layer_min_level` | `.Info` | of the `posthog.Request` layer only: a logger and `capture_log` send every level |
| `flush_at` | 100 | |
| `flush_interval_ms` | 3000 | only inside `run` and `with_background_flush`. On WebAssembly, only for a kept client |
| `max_batch_size` | 100 | |
| `max_queue_size` | 10000 | the **oldest** records are dropped beyond it, unlike events and spans: each record stands alone, and the newest say what is happening now |
| `rate_limit`, `rate_window_ms` | 10000 in 10000 ms | more are dropped until the window ends. `0` is no limit |

`Config.defaults` are for events and do not reach logs.

## Secrets

Texts and attributes are sent as they are. `before_send` does not see them, so every `BeforeSend` layer has `before_send_log` too, and `before_send_span` for [spans](traces.md#secrets). For values by name, `posthog.Redact(["email"])` does all three. Blood refuses a layer of your own without them:

```blood
layer Redact: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> { .Some(event.without("email")) }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> {
        if log.body().contains("password") { return .None }
        .Some(log.without("email"))
    }
    fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> { .Some(span) }
}
```

## Sending

- Logs have their own queue and requests. `flush` and `shutdown` send them after the events, and `report.logs` has `sent`, `lost` and `queued`. Like the counts of events, they are of that call: what a full queue or the rate limit dropped earlier is not in them.
- `client.log_counts()` has the counts since the client was made, and its `lost` has every lost record. `sent + lost + queued` is the number of records that were `.Queued` or `.RateLimited`.
- The other counts of the report, `pending()`, `Test.lost()` and `Reporter.lost` are about events only.
- During an outage records stay queued. Automatic flushes try again after 30 seconds, `flush` always tries.
- At shutdown, logs and spans keep a quarter of `shutdown_timeout_ms` when events take long to fail.
- Losses are one line on stderr. In code, the `lost_logs` operation of a `Reporter` layer gets a `posthog.LogLoss` with `count` and `reason`, also for records over the rate limit (`.RateLimited`) or the queue (`.QueueFull`). A layer without it gets `warn`:

| On stderr | Meaning |
|---|---|
| `log record(s) lost (http_413)` | one record is too large |
| `log record(s) lost (shutdown_outage)` | PostHog could not be reached before the program ended |
| `the log queue is full` | an outage, or records come faster than they are sent |
| `more than 10000 log records in 10000 ms` | over `rate_limit` |

## Check that it works

With `POSTHOG_DEBUG=1` stderr has a line for each record and each request, without the text of a record:

```
posthog: debug: queued a log record (ERROR), 1 in the queue
posthog: debug: a log record without text is not sent
posthog: debug: POST https://us.i.posthog.com/i/v1/logs: 200 for 1 log record(s), attempt 1
```

**A `200` does not prove that the records arrived:** PostHog gives it for unknown tokens too, and drops the records. So look for them in the project once:

- Give the client a resource attribute that only this run has: `resource_attributes: posthog.LogAttributes.new().with("run", run_id)`.
- With the PostHog MCP server, call `query-logs` with a filter of the type `log_resource_attribute` on that key, and `logs-count` for the number. With the `ph` CLI, use its `logs` commands: `ph logs --help`.
- Records appear within seconds, but allow a minute. Compare the number with `report.logs.sent`.
- Without either tool, ask the user to open Logs in PostHog and filter by the `service_name`.

## Tests

```blood
test "a declined card is logged" {
    provide { posthog.Test } {
        let client = posthog.Client.new(project_token: "phc_test")
        assert client.logger(distinct_id: "user-1").error("payment failed", [.Str("order", "o-7")]).is_queued()
        assert client.shutdown().is_complete()
        let logs = posthog.Test.logs()
        assert logs.len() == 1 && logs[0].level == .Error
        assert logs[0].attribute("order") == .Some(.Str { value: "o-7" })
    }
}
```
