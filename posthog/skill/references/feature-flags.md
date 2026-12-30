# Feature flags

Evaluate once for a person, then read:

```blood
let flags = client.evaluate_flags(
    posthog.FlagContext.new("user-1")
        .with_person_property("plan", "pro")
        .with_group("company", "acme")
)
if flags.is_enabled("new-checkout") { new_checkout() } else { old_checkout() }
match flags.get_flag("button-color") {
    .Some(.Variant { key }) => use_color(key),
    .Some(.Bool { .. }) | .None => use_color("default"),
}
let _ = client.capture(posthog.Event.new("user-1", "Checked Out").with_flags(flags.only_accessed()))
```

| Method | Gives |
|---|---|
| `is_enabled(key)` | `true` for an enabled flag or any variant. `false` when it is off **or missing** |
| `is_enabled(key, default_value: true)` | the same, but `true` when the flag is missing. A flag that was evaluated as off stays `false` |
| `get_flag(key)` | `.Some(.Bool { value })`, `.Some(.Variant { key })`, or `.None` when missing |
| `get_flag_payload(key)` | `Option<std.json.Value>` |
| `keys()` | the flags that were evaluated |
| `error()` | why flags are missing, as a `posthog.FlagsError`, or `None` after an evaluation that worked |
| `only(keys)`, `only_accessed()` | a copy with fewer flags, for `with_flags` |
| `detach()` | a copy that does not borrow the client, to read later through `client.attach_flags(kept)` |

## Limitations

- **Every `evaluate_flags` is a network request that the caller waits for.** There is no local evaluation, cache or polling. With the defaults it can take over 6 seconds when PostHog does not answer (two attempts of 3 seconds). On a hot path lower `request_flags_timeout_ms`, or set `request_flags_max_retries: 0`.
- **It never fails.** After a timeout, an error or a used-up quota, every flag reads as missing, so `is_enabled` is `false`. Name flags so that `false` is the safe side. For a flag that must stay on when PostHog cannot be reached, such as a kill switch, pass `default_value: true` to `is_enabled`. It applies only to a flag without a value: one that PostHog evaluated as off stays off.
- **`flags.error()` tells an outage from a flag that is off.** It is `.Some(.Timeout)`, `.Some(.ConnectionError)`, `.Some(.Api { status })`, `.Some(.QuotaLimited)`, `.Some(.Disabled)` or `.Some(.MissingDistinctId)` when no flag was evaluated, `.Some(.ErrorsWhileComputing)` when only some were, and `.None` otherwise. `e.code()` is its name and `e.hint()` what to change.
- Values are fixed when `evaluate_flags` returns. A long-running job has to evaluate again to see a change.
- A blank distinct id makes no request, and every flag reads as missing. For visitors, create an id and keep it, or their variant changes every time.
- Outside `run` and `with_background_flush`, `evaluate_flags` may also send a full event queue first, which adds to the wait.

## In tests

`posthog.Test.set_flag("new-checkout", true)` gives a flag its value under `provide { posthog.Test }`, and `posthog.Test.respond_with(503)` makes the evaluation fail. See the skill's Tests section.

## Common mistakes

- **One evaluation per flag.** `client.evaluate_flags(ctx).is_enabled("a")` followed by the same for `"b"` makes two requests. Keep `flags` and read both. PostHog bills by request.
- **One evaluation kept for everybody.** `flags` belongs to one person. Evaluate for each request or job, and never store it globally.
- **Moving a borrowed client into `run`.** Evaluate inside `run` because the flags borrow the client. For flags needed before it, or kept in a struct, write `let kept = flags.detach()`, and inside `let flags = client.attach_flags(kept)`, which makes no request. A snapshot taken before `client.with_background_flush` can be read inside it: that call only borrows the client.
- **Expecting stored properties to update.** `FlagContext.with_person_property` and `with_group_property` only affect this evaluation. To store them, capture `identify` or `group_identify`. That takes a moment to reach flags, so also pass the value here when it just changed.
- **Forgetting groups.** Flags that target groups need `with_group(type, key)` on the context. `with_group_property(type, key, value)` takes the group type first, unlike the method on `Event`.
- **Matching a variant with `is_enabled`.** It is `true` for every variant, `control` included. Use `get_flag`.

`with_flag_keys(["a", "b"])` evaluates only those flags. Any other flag then reads as missing. An empty list makes no request.

## Experiments

`is_enabled` and `get_flag` report the read as `$feature_flag_called`, once per person, flag and value for each client. When an experiment assigned the value, they also report `$experiment_exposure`. Experiments depend on these events:

- Read the flag **where the person meets the change**, not at startup. Reading it for people who never get there dilutes the result.
- `get_flag_payload` reports nothing. In an experiment, call `get_flag` as well.
- `send_feature_flag_events: false` turns reporting off for one read: `flags.is_enabled("x", send_feature_flag_events: false)`. Use it for logging and admin pages, not for the read that decides.
- Put flags on your own events with `with_flags(flags)`, or `flags.only_accessed()` to add only those you read. `only_accessed` does not count payload reads.
- Use the same distinct id for the flag and for the events the experiment measures.

## Server and client flags

PostHog can limit a flag to servers or clients. Native programs ask for server flags, and browsers for client flags. A program on a person's own device needs `runtime: .Some(.Client)` in its config, or `POSTHOG_RUNTIME=client` in its environment. Flags limited to the other side read as missing.

## When a flag reads as missing

1. Read `flags.error()`, or look on stderr for `the feature flags request failed (..)`, which ends with what to change. `POSTHOG_DEBUG=1` shows every flags request and how many flags it returned.
2. Look at `$feature_flag_error` on the `$feature_flag_called` event: `flag_missing` (wrong key, wrong project, disabled, or limited to the other runtime), `quota_limited`, `timeout`, `connection_error`, `api_error_<status>`.
3. Check that the token, `host` and flag are of the same project.
4. In a browser test, note that PostHog treats headless Chrome as a bot and gives it no flags.
