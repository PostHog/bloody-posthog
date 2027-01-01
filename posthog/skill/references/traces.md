# Traces

Spans for [PostHog distributed tracing](https://posthog.com/docs/distributed-tracing): how long each step of a request took, across functions and services. The program makes them with Blood's own `std.Log` spans, and the SDK sends them. This is not AI tracing, which the SDK does not have.

| What | How |
|---|---|
| Time a piece of work | `std.Log.with_span("db.query") { .. }` inside the `posthog.Request(client, .{})` layer |
| The same for a whole request, with its person and the trace of its caller | `posthog.Request(client, tracing)`: [below](#one-request) |
| Add an event, a link or what went wrong to an open span | `client.add_span_event`, `client.add_span_link`, `client.set_span_error` |
| A span with your own times | `client.capture_span(posthog.SpanRecord.new(name, began, ended))` |
| A span of Blood's `otel` package | `client.capture_span(posthog.otel.record(done))` |

**Tracing is off until the config has `traces`.** Without it no span is sent, and the first use of `capture_span` is one warning on stderr: `spans are not sent, because the client has no traces`.

## `std.Log` spans

```blood
pub fn main() {
    provide { posthog.Live, std.Log.Null } {
        let client = posthog.Client.new(
            logs: posthog.LogsConfig { service_name: "checkout", environment: "production" },
            traces: .Some(posthog.TracesConfig {}),
        )
        posthog.run(client) { c => run_app(c) }
    }
}

fn run_app(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, distinct_id: "user-1") } {
        std.Log.with_span("GET /orders/:id", [.Str("otel.kind", "server"), .Str("order", "o-7")]) {
            std.Log.with_span("db.query") { std.Log.info("loaded") }
        }
    }
}
```

- Provide the layer in a function that **takes** the client. It also sends the log records, which have the ids of the span around them, and makes exceptions of `std.Log.error`. For spans alone, set `logs: posthog.LogsConfig { layer_enabled: false }` and `log_exceptions: false` in the config.
- A span inside another one is its child. A body that fails gives the span the status `error`.
- **Keep the name constant**: `GET /orders/:id`, never `GET /orders/7`. PostHog groups by it. What varies is a field.
- Fields become attributes. The field `otel.kind` sets the kind instead: `server`, `client`, `producer`, `consumer`, or `internal`, which is the default. `otel.trace_state` sets the `tracestate` of a span that continues the trace of a caller.
- Where a block does not fit: `let span = std.Log.span("job")`, then `span.end()` or `span.end_with(.Ok, [.Uint("rows", 3)])`. The compiler refuses a program that forgets to end it.
- The spans are about the person and the session of the layer, so provide it around the first span of a request.
- **A forked task is in the first open span of the request.** For another one, provide `posthog.LogSpan(span.context())` around the fork, or open one in the task with `std.Log.span_at(.Info, "", span.context(), "task")`.
- Spans of `info` and above are sent. `std.Log.span_at(.Debug, ..)` needs `layer_min_level: .Debug` in `LogsConfig`, or a log underneath that wants that level.

## One request

On a server, provide `posthog.Request` once for each request, around its first span. It is the one layer of the SDK over `std.Log`:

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

- It takes a `posthog.TracingContext`, or its fields by name: `posthog.Request(client, distinct_id: user_id.clone())`. With nothing to say: `posthog.Request(client, .{})`.
- The first span continues `trace`, with its `trace_state`. Do not pass either to `span_at` again.
- Without a `trace`, the request is part of the span that is open around it, if there is one. **Do not open a span around a server loop**, or all requests share its trace.
- Records, spans, and exceptions of `std.Log.error` have the person and the session. `capture` and `capture_exception` still need the distinct id.
- **Forked tasks share the person, the trace and the steps.** Until a task opens a span, it is in the first open span of the request, not in the one around the fork. Where that matters, provide `posthog.LogSpan(span.context())` around the fork.
- It works without `traces` in the config: the spans are then not sent, and the records and exceptions still share their ids. `logs: posthog.LogsConfig { layer_enabled: false }` leaves the log records out, and `log_exceptions: false` the exceptions and steps.
- Around what is not a request, such as the start of the program or a job, provide `posthog.Request(client, .{})`. The requests inside it send their own. **Do not leave it at one layer around all requests of a server:** the steps of an exception would be those of all of them.
- Give it a `provide` of its own, inside `BeforeSend` or `posthog.Redact`.

## Events, links and what went wrong

```blood
fn charge(client: posthog.Client, queued_by: std.log.SpanContext) needs { posthog.Services, std.Log } {
    std.Log.with_span("charge", [.Str("otel.kind", "client")]) {
        let _ = client.add_span_link(queued_by)
        let _ = client.add_span_event("retry", [.Uint("attempt", 2)])
        let _ = client.set_span_error("insufficient funds")
    }
}
```

- They are about the open span of the task. For another one, pass its `context()` as the last argument: `client.add_span_event("retry", [], span.context())`.
- Each returns `false` when there is no open span that `Request` will send, or no room: 128 events (`max_events_per_span`) and 128 links.
- `set_span_error` sets the status `error` with a message. The block does not have to fail. Only `span.end_with(.Ok, ..)` replaces it. Keep secrets out of the message.
- Inside the block of a span, a `provide` with a `fork` in it needs a function of its own: `bad_callback` in [SKILL.md](../SKILL.md#compiler-errors-to-expect).

## Your own times

For work that is over, such as what another system reports:

```blood
fn report_import(client: posthog.Client, began: std.time.Timestamp, ended: std.time.Timestamp) needs { posthog.Services } {
    let whole = posthog.new_span_context()
    let _ = client.capture_span(posthog.SpanRecord.new("read", began, ended).with_parent(whole))
    let record = posthog.SpanRecord.new("import", began, ended).with_context(whole).with_kind(.Consumer).with("rows", 3u64)
    let _ = client.capture_span(record.with_status(.Error, "3 rows are not valid"))
}
```

- Without `with_parent` or `with_context` it is inside the open span of the task, or the first of a trace.
- It has `with`, `with_attributes`, `with_event`, `with_link` and `with_status` too.
- `capture_span` returns a `posthog.SpanCaptured`: `.Queued`, `.Disabled`, `.Dropped` (by `BeforeSend`) or `.QueueFull`. `is_queued()` is the short form.

## Across services

A request brings the trace of its caller in the `traceparent` header. `posthog.TracingContext.read` finds it, and the `posthog.TracingHeaders` layer passes the open span on: [tracing-headers.md](tracing-headers.md). `posthog.Request` continues it. To continue another trace inside a request, name it as the parent of a span:

```blood
fn handle(client: posthog.Client, tracing: posthog.TracingContext) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, distinct_id: tracing.distinct_id.clone()) } {
        let span = std.Log.span_at(.Info, "", tracing.trace, "GET /orders/:id", [.Str("otel.kind", "server"), .Str("otel.trace_state", tracing.trace_state)])
        defer span.end()
        std.Log.with_span("db.query") {}
    }
}
```

A header that is missing or not valid starts a new trace. A trace that the caller did not sample is still sent, and passed on as not sampled. An exception that is captured inside a span has its `$trace_id` and `$span_id`.

## The `otel` package

Only for a program that already makes spans with it. Next to `posthog` in `deps`, at the same tag, and with `Dep { name: "otel", source: .Blood, caps: [.Clock, .Env, .Random] }`:

```blood
Dep {
    name: "posthog.otel"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.14.0", path: "otel" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
}
```

```blood
fn charge_with_otel(client: posthog.Client) needs { posthog.Services } fails { std.os.Errno } {
    let tracer = otel.Tracer.new(otel.TracerConfig {})?
    let span = tracer.start_now("charge", .Client)
    span.record_error("CardDeclined", "insufficient funds", std.sys.Clock.wall().ns.to_u64())
    if span.finish_now() is .Some(done) { let _ = client.capture_span(posthog.otel.record(done)) }
}
```

- Make one tracer and keep it. These spans do not know the open `std.Log` span: pass its `context()` as `otel.TraceContext { span: ctx }`, the third argument of `start_now`.
- `finish` returns `None` for a span that the tracer's `sampler` left out.
- Every span arrives with the scope of the SDK, not that of the tracer.

## Config

`posthog.Client.new(traces: .Some(posthog.TracesConfig { .. }))`. A number that is 0 becomes the default.

| Field | Default | |
|---|---|---|
| `service_name`, `service_version`, `environment` | those of `LogsConfig` | set the name in one of the two, or as `OTEL_SERVICE_NAME`: PostHog groups by it |
| `resource_attributes` | none | those of `LogsConfig` are added |
| `flush_interval_ms` | 5000 | only inside `run` and `with_background_flush`, and not on WebAssembly |
| `max_export_batch_size` | 512 | the most spans in a request, and how many trigger a send |
| `max_queue_size` | 2048 | **new** spans are dropped beyond it, because the spans before them may be their parents |
| `max_live_spans` | 10000 | open at the same time. More are not sent |
| `max_span_age_ms` | 3600000 | the age from which an open span makes room for a new one at that limit |
| `max_attributes_per_span`, `max_events_per_span` | 128 | the first ones are kept |
| `max_attribute_value_length` | 8192 | in bytes. The rest of a text is cut off |

There is no sampling setting. To keep a share of all traces, drop spans in `before_send_span` by `trace_id()`, which keeps the spans of a trace together.

## Secrets

Names and attributes are sent as they are. `posthog.Redact(["email"])` removes attributes by name. For names of spans, or to drop spans, write `before_send_span` in a `BeforeSend` layer:

```blood
layer RedactSpans: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> { .Some(event) }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> { .Some(log) }
    fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> {
        if span.name() == "GET /health" { return .None }
        .Some(span.without("email"))
    }
}
```

- Read with `name`, `kind`, `status`, `status_message`, `attribute`, `duration_ns`, `trace_id`, `span_id` and `parent_span_id`. Change with `with_name`, `with`, `without`, `with_status_message` and `without_events`. The ids cannot be changed.
- `without` also removes the key from the events and links of the span.
- Dropping a span leaves its children without a parent in PostHog. Drop only spans without children, or whole traces.

## Sending

- Spans have their own queue and requests. `flush` and `shutdown` send them after events and logs, and `report.spans` has `sent`, `lost` and `queued`. `client.span_counts()` has the counts since the client was made.
- **Ending a `std.Log` span never sends.** Without `run` or `with_background_flush`, spans wait for `flush` or `shutdown`.
- A batch that fails is sent again, up to `request_capture_max_retries` times, and then lost. Automatic flushes wait 30 seconds after that.
- Losses are one line on stderr. In code, the `lost_spans` operation of a `Reporter` layer gets a `posthog.SpanLoss` with `count` and `reason`. A layer without it gets `warn`:

| On stderr | Meaning |
|---|---|
| `span(s) lost (http_413)` | one span is too large |
| `span(s) lost (http_503)`, or another code | every attempt failed with it |
| `the span queue is full` | an outage, or spans come faster than they are sent |
| `spans are open at the same time` | over `max_live_spans` |

- A `match` on the `reason` needs an arm for `.TooManyOpenSpans`, or `_ =>`.

## Check that it works

With `POSTHOG_DEBUG=1` stderr has a line for each span that ends and each request:

```
posthog: debug: queued a span, 1 in the queue
posthog: debug: POST https://us.i.posthog.com/i/v1/traces: 200 for 1 span(s), attempt 1
```

No `queued a span` line means that no span was queued. Check `traces` in the config, that the code runs inside `posthog.Request`, the level of the span, and that it ended. A `BeforeSend` layer that drops it, or a full queue, has a line of its own.

**A `200` does not prove that the spans arrived:** PostHog gives it for unknown tokens too, and drops the spans. So look for them in the project once:

- Give the client a resource attribute that only this run has: `traces: .Some(posthog.TracesConfig { resource_attributes: posthog.LogAttributes.new().with("run", run_id) })`.
- With the PostHog MCP server or the `ph` CLI, look for the spans with that `run` attribute, and compare their number with `report.spans.sent`. Check that a child names its parent, and that the first span of a request has the person.
- Without either tool, ask the user to open the traces of the `service_name` in PostHog.

## Tests

```blood
fn pay_for(client: posthog.Client) needs { posthog.Services, std.Log } {
    provide { posthog.Request(client, .{}) } { std.Log.with_span("pay", [.Str("order", "o-7")]) {} }
}

test "a payment is traced" {
    provide { posthog.Test, std.Log.Null } {
        let client = posthog.Client.new(project_token: "phc_test", traces: .Some(posthog.TracesConfig {}))
        pay_for(client)
        assert client.shutdown().is_complete()
        let spans = posthog.Test.spans()
        assert spans.len() == 1 && spans[0].name == "pay" && spans[0].status == "unset"
        assert spans[0].attribute("order") == .Some(.Str { value: "o-7" })
    }
}
```

A span arrives before the one around it, because it ends first.
