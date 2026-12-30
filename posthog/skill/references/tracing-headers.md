# Tracing headers

They link the events, logs and errors of several services to one person, session and trace.

| Header | Carries | Sent by |
|---|---|---|
| `X-POSTHOG-DISTINCT-ID`, `X-POSTHOG-SESSION-ID` | the person and the browser session | `posthog-js` with `tracing_headers`, `posthog.TracingHeaders` |
| `traceparent` | the trace (W3C) | OpenTelemetry, `posthog-js` with `trace_propagation_targets`, `posthog.TracingHeaders` |
| `tracestate` | what other tracing systems say about that trace (W3C) | OpenTelemetry, `posthog.TracingHeaders` |

`http` below is Blood's own package. Add it to `deps` to use it: `blood pkg add http`.

## Read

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

- `TracingContext.read` takes any function from a header's name to its `Option<str>`, so it works with every server. Names are compared without letter case by the server's function. A header that is missing, or a `traceparent` that is not valid, is left out. An id loses its control characters and surrounding spaces, and what is past 1000 characters. It never fails.
- `tracing.trace_state` is the `tracestate`, only next to a valid `traceparent`. One that is not valid is left out and the trace stays. Over 512 characters it loses whole entries. Of several `tracestate` headers, `http.Request.header` returns the first.
- `posthog.Request` sends the `tracestate` with the spans of the request. With the separate layers, the field `otel.trace_state` on the span that continues the trace does it for that span and those inside it: `.Str("otel.trace_state", tracing.trace_state)`. It is not an attribute, but the log underneath sees it. A span without a caller ignores it.
- There is no global request context. Pass `tracing` to what needs it.
- `with_tracing` fills the person and the session where the event has none. An id of the event wins. With neither, the event has no person profile.
- **Never use these ids for login or permissions: anyone can send them.** When the program knows the person, use that id: `posthog.Event.new(user_id, "Checked Out").with_tracing(tracing)`.
- Flags: `posthog.FlagContext.new(tracing.distinct_id)`. A blank id makes no request.

For the trace of each product:

| | How |
|---|---|
| Everything of a request | `posthog.Request(client, tracing)`: [traces.md](traces.md#one-request) |
| `std.Log` records without it | open a span with the trace as its parent, inside `posthog.Logs`: `std.Log.span_at(.Info, "", tracing.trace, "checkout")` |
| A logger | `client.logger(distinct_id: tracing.distinct_id, session_id: tracing.session_id, trace: tracing.trace)` |
| Exceptions in such a span | nothing to do, also with `capture_exception`. The layer can be `posthog.Traces`, `posthog.Logs` or `posthog.LogExceptions` |
| Exceptions outside a span | `posthog.Event.exception(e).with_tracing(tracing)` |

Other events do not get the trace. Forked tasks have it inside `posthog.Request`, or inside `posthog.LogSpan(span.context())`: for `std.Log`, `capture_exception` and `posthog.TracingHeaders`.

## Send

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

- Only requests inside the block that use `http.Client` get headers. Provide it in a function that **takes** the client, like `posthog.Logs`.
- Both lists are empty by default. Ask the user which hosts are theirs, and never list one of a third party.
- `example.com` is that exact host. `*.example.com` is every subdomain at any depth, not `example.com` itself. After `*.` there have to be two labels or more: `*.com` and `*.internal` match nothing, and `Reporter.warn` names them the first time that a client has any.
- **Prefer exact hosts.** With a wildcard every subdomain gets the person and the session, also one that a third party hosts.
- In `tracing_headers`, leave out scheme, port and path. `trace_propagation_targets` also takes an origin, such as `https://api.example.com:8443` or `https://*.example.com:8443`.
- The `traceparent` is the open `std.Log` span, then `context.trace`, then a new trace for each request. One that the request has stays, with its own `tracestate` or none.
- `context.trace_state` goes along as `tracestate` when the `traceparent` is in the trace of `context`.
- Old `X-POSTHOG-*` headers on a request are replaced. When an id is not plain ASCII, none is sent.
- To follow redirects, set `redirects: .Some(.{})`, an `http.RedirectConfig`: the host of each is checked. Do not provide `http.Client.Redirects` as well. In the wrong place it takes the headers to whatever host a redirect leads to.
- In a browser, another origin has to allow the headers with CORS (`Access-Control-Allow-Headers`, with `tracestate` when the context has one), or the request fails.
- The SDK's own requests never get these headers, and a disabled client adds none.

The headers work without `traces` in the config. To send the spans too, see [traces.md](traces.md).
