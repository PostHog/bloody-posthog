# bloody-posthog

> 🎄 A Christmas proof of concept. It is not production ready.

A PostHog SDK for [Blood](https://github.com/anomalyco/blood). It captures analytics events through capture v1 (`POST /i/v1/analytics/events`) and evaluates feature flags (`POST /flags/?v=4`). It has no local flag evaluation, AI or exception capture.

## Install

Blood installs packages from Git. Add the SDK to `package.blood`, then run `blood pkg lock`:

```blood
Package {
    name: "app"
    entry: "app.main"
    deps: [
        Dep {
            name: "posthog"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.1.0", path: "posthog" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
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

The capabilities are what sending over HTTPS needs; Blood asks you to approve them. In a workspace, `grants` go in `workspace.blood`. The SDK is tested with Blood 0.0.25.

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
- `flush` sends the queue and waits for the result. `shutdown` does the same and releases the client. The compiler refuses a program that can skip `shutdown`.
- Functions that capture declare `needs { posthog.Services }`. `posthog.Live` gives `main` the network, clock and other machine access the SDK uses; Blood requires that line.

The capture that fills the queue to `flush_at` sends it before returning. During an outage that takes until the retries run out, up to a minute with the default settings. To keep captures off the network, run your program inside `with_background_flush`, which also flushes every `flush_interval_ms`:

```blood
client.with_background_flush() {
    run_server(client)
}
```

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
| `request_capture_timeout_ms` | 15000 | |
| `request_flags_max_retries` | 1 | at most 10 |
| `request_flags_timeout_ms` | 3000 | for each attempt |
| `compression` | `.Gzip` | or `.None`, for events only |
| `disable_geoip` | `true` | |
| `defaults` | none | see [Default properties](#default-properties) |
| `disabled` | `false` | for tests |

`POSTHOG_RELEASE_ID`, when set, is sent as `$release_id`.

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

The SDK writes one line to stderr when events are lost, without event content, and one when a flags request fails. To handle these in code, write a `posthog.Reporter` layer and provide it inside `posthog.Live`, like a `BeforeSend` layer. `lost` receives each event's uuid, name and reason, such as `http_401` or PostHog's own `invalid_options`. `warn` receives everything else as text: a failed flags request, a full queue, or a token that disables the client. A failed flags request loses no events: its flags read as missing, and the reads say why in `$feature_flag_error`.

The queue is in memory. A process that traps or is killed loses it.

## Develop

```sh
blood check && blood lint && blood test
scripts/test-package.sh # installs the SDK from a Git tag, as a user does
```

`compliance` is the adapter for the [SDK test harness](https://github.com/PostHog/posthog-sdk-test-harness):

```sh
PORT=8080 blood run compliance.main
# in a checkout of posthog-sdk-test-harness
uv run posthog-test-harness run --adapter-url http://localhost:8080 --mock-url http://127.0.0.1:8081 --sdk-type server
```

### Release

1. Set the new version in `posthog/package.blood`, `LIB_VERSION` and the README. CI checks that they match.
2. After merging, tag the commit: `git tag v0.1.0 && git push origin v0.1.0`. The tag is the release.

## License

[MIT](LICENSE)
