# Logs

Structured log records for [PostHog Logs](https://posthog.com/docs/logs). Logs say what the program did (requests, retries, timeouts), events what a person did. Do not send the same thing as both.

| What | How |
|---|---|
| A record about a request | `client.logger(distinct_id: ..)`, then `logger.info(..)` |
| A record with flags, a trace, or nested values | `client.capture_log(posthog.LogRecord.new(..))` |
| Everything the program logs with `std.Log` | the `posthog.Logs(client)` layer |

`posthog.Log`, without the `s`, is the layer that makes exceptions of errors: [error-tracking.md](error-tracking.md#exceptions-from-stdlog). To have both, provide one inside the other.

## Logger

```blood
let logger = client.logger(distinct_id: "user-1", session_id: "0199c3e8-4c7b-7e2e-9f21-2b6d5a1c9e00")
logger.info("checkout started", [.Uint("items", 3)])
logger.error("payment failed", [.Str("order", "o-7")])
```

- `trace`, `debug`, `info`, `warn`, `error`, `fatal`, each with a text and optional `std.log.Field`s: `.Str`, `.Int`, `.Uint`, `.Float`, `.Bool`. They return nothing.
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
- `with` takes any `std.Json` value, and leaves the attribute out for `null`. For a float that may be NaN or infinite use `with_float`, which sends those as the text `NaN` or `Infinity`, as `with_fields` and the logger do. `with` sends `[Unserializable]` for them, and leaves them out inside a list or struct.
- `with_trace(span)` takes a `std.log.SpanContext`, for example from `std.log.SpanContext.parse_traceparent(header)`. `with_trace_id` and `with_span_id` take 32 and 16 hexadecimal digits: PostHog clears ids of another length.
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
    provide { posthog.Logs(client) } {
        std.Log.info("checkout started", [.Uint("items", 3)])
    }
}
```

- `std.Log.Null` prints nothing. Use the program's own log layer in its place to keep its output.
- Provide the layer in a function that **takes** the client. Blood refuses it where the client is created (`layer_captures_borrow`).
- It sends `info` and above. `min_level: .Debug` sends more.
- **Text printed straight to stdout or stderr is not captured**, for example with `std.sys.Stdio.eprintln`. Log it with `std.Log` or a logger instead.
- Its records have no person. Around the code of one request, provide `posthog.LogsFor(distinct_id: user_id.clone())` inside `posthog.Logs`. It takes `session_id` too, and covers forked tasks. A record that has the field `posthogDistinctId` keeps its own.
- A target becomes `log_target`.
- A record inside `std.Log.with_span` has the span's trace. The spans are not sent. A `.Debug` or `.Trace` span counts only when `min_level` or the log underneath wants that level. A forked task does not inherit the span: open one there with `std.Log.span_at` and the parent's `context()`.
- **Use it with `run` or `with_background_flush`.** Without, its records wait for `flush` or `shutdown`.

## Config

`posthog.Client.new(project_token: token, logs: posthog.LogsConfig { .. })`:

| Field | Default | |
|---|---|---|
| `service_name` | `unknown_service` | always set it: PostHog groups logs by it |
| `service_version`, `environment` | none | |
| `resource_attributes` | none | `posthog.LogAttributes.new().with("region", "eu")` |
| `min_level` | `.Info` | of the `posthog.Logs` layer only |
| `flush_at` | 100 | |
| `flush_interval_ms` | 3000 | only inside `run` and `with_background_flush`, and not on WebAssembly |
| `max_batch_size` | 100 | |
| `max_queue_size` | 10000 | the **oldest** records are dropped beyond it |
| `rate_limit`, `rate_window_ms` | 10000 in 10000 ms | more are dropped until the window ends. `0` is no limit |

`Config.defaults` are for events and do not reach logs.

## Secrets

Texts and attributes are sent as they are. `before_send` does not see them, so a program that redacts events needs `before_send_log` too:

```blood
layer Redact: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> { .Some(event.without("email")) }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> {
        if log.body().contains("password") { return .None }
        .Some(log.without("email"))
    }
}
```

## Sending

- Logs have their own queue and requests. `flush` and `shutdown` send them after the events, and `report.logs` has `sent`, `lost` and `queued`. Like the counts of events, they are of that call: what a full queue or the rate limit dropped earlier was a warning then. The other counts of the report, `pending()`, `Test.lost()` and `Reporter.lost` are about events only.
- During an outage records stay queued. Automatic flushes try again after 30 seconds, `flush` always tries.
- At shutdown, logs keep a quarter of `shutdown_timeout_ms` when events take long to fail.
- Losses are one line on stderr. In code, the `lost_logs` operation of a `Reporter` layer gets a `posthog.LogLoss` with `count` and `reason`, also for records over the rate limit (`.RateLimited`) or the queue (`.QueueFull`). A layer without it gets `warn`:

| On stderr | Meaning |
|---|---|
| `log record(s) lost (http_413)` | one record is too large |
| `log record(s) lost (shutdown_outage)` | PostHog could not be reached before the program ended |
| `the log queue is full` | an outage, or records come faster than they are sent |
| `more than 10000 log records in 10000 ms` | over `rate_limit` |

With `POSTHOG_DEBUG=1` there is a line for each `POST` to `/i/v1/logs`. **A `200` does not prove that the token is right:** PostHog gives it for unknown tokens too, and drops the records. Check in PostHog's Logs that the `service_name` is there.

## Tests

```blood
test "a declined card is logged" {
    provide { posthog.Test } {
        let client = posthog.Client.new(project_token: "phc_test")
        client.logger(distinct_id: "user-1").error("payment failed", [.Str("order", "o-7")])
        assert client.shutdown().is_complete()
        let logs = posthog.Test.logs()
        assert logs.len() == 1 && logs[0].level == .Error
        assert logs[0].attribute("order") == .Some(.Str { value: "o-7" })
    }
}
```
