# Product analytics

## Capture

```blood
let id = client.capture(
    posthog.Event.new("user-1", "Checked Out")
        .with("amount", 42u64)
        .with_group("company", "acme")
)
```

Returns a `posthog.Captured`, which says what became of the event:

| Value | Meaning |
|---|---|
| `.Queued { uuid }` | queued, not delivered yet. `flush` and `shutdown` report the delivery |
| `.Disabled` | the client sends nothing: no usable token, or `disabled: true` |
| `.Dropped` | your `BeforeSend` layer returned `None` |
| `.Refused { reason }` | the event cannot be sent: `.MissingEventName`, `.MissingDistinctId`, `.MissingGroup`, `.UnserializableProperty` or `.QueueFull` |

`id.uuid()` gives the uuid as an `Option<str>`, and `id.is_queued()` a `bool`. Nothing has to be handled: `let _ = client.capture(..)` is fine.

Name events in a fixed form such as `Object Verbed`, and put what varies in properties. `"Bought ${item}"` as a name makes a new event for every item.

| Method | Sets |
|---|---|
| `with(key, value)` | a property: text, number, bool, `Vec`, a struct with `@derive(std.Json)` or a `std.json.Value` |
| `with_person_property(key, value)` | a person property (`$set`) |
| `with_person_property_once(key, value)` | a person property, unless the person has it (`$set_once`) |
| `with_group(type, key)` | a group for this event |
| `with_group_property(key, value)` | a group property, only on `Event.group_identify` |
| `with_option(key, value)` | a capture option, such as `process_person_profile` |
| `with_flags(flags)` | flag values, for breakdowns and experiments |
| `with_timestamp(at)` | when it happened, for imports. The default is now |
| `with_uuid(uuid)` | its own uuid. Text that is not a UUID is replaced, with a warning |
| `with_geoip_disabled(bool)` | overrides `disable_geoip` |

`with` takes any key, so a typo such as `.with("$$sett", ..)` is not caught. Prefer the typed methods over writing `$set` or `$groups` yourself.

`$session_id` and `$window_id` must be text. Other types are left out with a warning. The SDK never creates sessions.

## People

```blood
let _ = client.capture(posthog.Event.identify("user-1").with_person_property("plan", "pro"))
let _ = client.capture(posthog.Event.alias("user-1", "anonymous-7"))
```

- `identify` and `alias` build events. **Nothing is sent until you `capture` them.**
- `identify` updates a person. It does not log anybody in: later events still need the distinct id.
- `identify` does not link an anonymous id. `alias(distinct_id, alias)` does: the known id comes first, the anonymous one second. Merging people cannot be undone, so never alias ids of different people.
- Use a stable id from your database, not an email address or a name that can change.

### Anonymous events

- A blank distinct id sends the event under a new random id, without a person. Two such events are never connected.
- To follow a visitor before login, create an id yourself, keep it (cookie, file, database) and pass it every time.
- An event with a distinct id gets a person profile unless you add `.with_option("process_person_profile", false)`.
- `$identify`, `$create_alias`, `$groupidentify`, `$merge_dangerously`, `$set` and `$set_once` turn profiles on even when `defaults` turns them off. Only the event's own option turns them off, and PostHog then ignores the event.

## Groups

```blood
let _ = client.capture(posthog.Event.group_identify("company", "acme").with_group_property("tier", "team"))
let _ = client.capture(posthog.Event.new("user-1", "Invited Teammate").with_group("company", "acme"))
```

`group_identify` updates the group only. It does not put the person or later events in the group: add `with_group` to **every** event that belongs to it.

## Properties for every event

```blood
let client = posthog.Client.new(project_token: token, defaults: posthog.Defaults.new().with("region", "eu"))
```

The event's own value wins, also when it is `null`. `defaults` are fixed when the client is made, so keep anything about a person or request out of them.

## Change or drop events

To remove values by name, provide `posthog.Redact(["email", "card_number"])` inside `posthog.Live`. It covers events with their person properties, log records, spans and exception steps, also inside lists and objects. The names are exact, and texts are not read. The `resource_attributes` of the config do not go through it. For everything else, write a layer:

```blood
layer Redact: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> {
        if event.name() == "Internal" { return .None }
        .Some(event.without("email"))
    }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> { .Some(log.without("email")) }
    fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> { .Some(span.without("email")) }
}
```

Provide it **inside** `posthog.Live`, around the code that captures: `provide { posthog.Live } { provide { Redact } { .. } }`. In the same `provide` as `posthog.Live` it is refused as `ambiguous_provider`.

- It also sees the SDK's events: `$feature_flag_called`, `$experiment_exposure` and `$exception`. Dropping the first two breaks flag usage and experiment results.
- It runs inside `capture`, so keep it fast.
- Read with `name`, `distinct_id`, `property` and `option`. Person properties are under `$set` and `$set_once`, groups under `$groups`: `without("email")` does not remove an email set with `with_person_property`.
- An event renamed to `$identify` or similar needs `process_person_profile` set by the hook.

## Delivery

- `capture` queues. The queue is sent at `flush_at`, every `flush_interval_ms` inside `run` or `with_background_flush`, on `flush` and on `shutdown`.
- **Inside `posthog.run(client) { client => .. }`**, `capture` never waits. The end of the block sends what is left and shuts the client down, within twice `shutdown_timeout_ms`.
- `client.with_background_flush() { .. }` is the first half of `run`, for a client that is shut down elsewhere.
- **Without either**, the capture that reaches `flush_at` sends before it returns. In an outage that is about a minute with the defaults, and up to two and a half when PostHog asks for long waits. Later captures then leave the network alone for up to 30 seconds.
- An outage loses the batch that ran out of retries. The rest stays queued, up to `max_queue_size`. Beyond that, new events are refused with `.QueueFull`, which a `Reporter` layer gets in `lost` for each event. Stderr has one line for as long as the queue stays full.
- `flush` waits for the network and returns a `posthog.FlushReport`: `sent` (PostHog accepted them), `lost`, `queued` (still waiting), and `stopped`, the reason it ended early. `report.is_complete()` is `true` when nothing was lost and nothing is left. `shutdown` returns the same, and reports what it could not send as lost.
- Do not call `flush` after every event. Do call it before anything that ends the process without running `defer`, such as `std.os.exit`.
- Short programs without `run` need neither: capture, then let `defer client.shutdown()` send.
- Share one client between tasks by reference. That is safe.

To handle losses in code, write a `posthog.Reporter` layer with `lost(loss: posthog.Loss)` and `warn(message: str)`, and provide it inside `posthog.Live`. It replaces the lines on stderr. Each lost event has a `reason`, a `posthog.LossReason` to `match` on: `.Http { status }`, `.Timeout`, `.ShutdownOutage`, `.Server { details }` for PostHog's own refusal, and more. `reason.code()` is its name on stderr and `reason.hint()` what to change. Do not capture events from the layer.
