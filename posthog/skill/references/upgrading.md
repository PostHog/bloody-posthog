# Upgrading

To move a program from an older version of the SDK to the one of this skill. While the version starts with `0`, a minor version can change the API.

Rule files for `blood rewrite` are in the [`migrations`](../migrations) folder of this skill, one for each version that has rewrites or places to name: `to-0.13.0.rules` is for a program written for the version before 0.13.0. A rule either rewrites the code, or prints a note with the file and line of what to change by hand.

## Steps

Upgrade **one version at a time**, in the order of the table below. A rule file needs a program that builds with the version before it, and `blood rewrite` refuses a tree with changes, so several files cannot run in a row.

1. Find the installed version: the `tag` of the `posthog` dependency in `package.blood`.
2. Make sure that this skill is that of the version you upgrade **to**. The skill in Blood's package cache is still the old one at this point, and has no newer rule files. Take the new one from the repository:

   ```sh
   sdk=$(mktemp -d) && git clone --depth 1 --branch vX.Y.Z https://github.com/PostHog/bloody-posthog.git "$sdk"
   ls "$sdk/posthog/skill/migrations"
   ```

3. Commit the program's changes, and check that it builds: `blood check`.
4. Take the next version after the installed one in the table below. If it has a rule file, run it **before** changing the tag. Without `--apply` it only shows what it would do:

   ```sh
   blood rewrite "$sdk/posthog/skill/migrations/to-0.11.0.rules"
   blood rewrite "$sdk/posthog/skill/migrations/to-0.11.0.rules" --apply
   ```

   Keep the notes it prints: they name the file and line of what step 6 changes by hand.
5. Set the `tag` of `posthog`, and of `posthog.native`, `posthog.web` and `posthog.otel` where the program has them, to that version. All of them have the same tag. Run `blood pkg lock`. At the version of this skill, also run [`scripts/check-install.sh`](../scripts/check-install.sh), which prints the `deps` and `grants` that it needs. For a version on the way, its row names them.
6. Run `blood check`, and make the changes of that version's row. The [compiler errors](../SKILL.md#compiler-errors-to-expect) of the skill name the common ones.
7. Run the program's tests and commit. Then go back to step 4, until the tag is that of this skill.
8. Run the program once with `POSTHOG_DEBUG=1`, as for a new install.

Do not skip a version's row because the program compiles: a change of a default or of what is sent is not a compiler error.

## What each version changed

Only what a program has to change, or what it does differently without a change. `CHANGELOG.md` in the repository has the rest.

| To | Rules | Change by hand |
|---|---|---|
| 0.7.0 | `to-0.7.0.rules` rewrites `.is_some()` and `.is_none()` on a capture | `capture` and `capture_exception` return a `posthog.Captured`: use `.is_queued()` or `.uuid()`. `flush` and `shutdown` return a `posthog.FlushReport`: write `let _ = client.flush()` where it is the last line of a block. Remove `allow_ffi: true` from the `posthog` dependency. For stack traces or `supervise`, add the `posthog.native` package and provide `posthog.native.Live`. `LostEvent.reason` is a `posthog.LossReason`: use `reason.code()` for the text. A program without `host` in code now follows `POSTHOG_HOST` |
| 0.8.0 | none | `posthog.CAPTURE_PATH`, `posthog.FLAGS_PATH`, `posthog.native.Dyld`, `posthog.native.Glibc` and `posthog.native.Posix` are no longer public |
| 0.9.0 | `to-0.9.0.rules` rewrites `posthog.Client.new(token)` | The token has a name everywhere: `posthog.Client.new(project_token: token, host: host)`, `posthog.supervise(project_token: token) { .. }`. `posthog.Client.new(flush_at: 20)` takes the token from `POSTHOG_PROJECT_TOKEN` |
| 0.10.0 | `to-0.10.0.rules` names the places | A program that provides the services one by one adds `posthog.OsInfo.Files` or `posthog.OsInfo.None`. A `match` on `posthog.LossReason` without `_` needs an arm for `.RateLimited` |
| 0.11.0 | `to-0.11.0.rules` renames `posthog.Log` to `posthog.LogExceptions` | Every `BeforeSend` layer needs `before_send_log`. `capture_log` and the functions of a logger return a `posthog.LogCaptured`: write `let _ = logger.info(..)` where it is the last line of a block. `LogsConfig.min_level` is `layer_min_level` |
| 0.12.0 | none | Where a struct is passed to `client.logger`, it is a `posthog.LoggerContext`, not a `posthog.LogContext`. `client.logger(distinct_id: id)` and `posthog.LogsFor` do not change |
| 0.13.0 | `to-0.13.0.rules` names the places | Needs Blood 0.0.26. Add the grant for `["posthog", "otel"]` that `check-install.sh` prints. Every `BeforeSend` layer needs `before_send_span`. A `match` on `posthog.LossReason` without `_` needs an arm for `.TooManyOpenSpans`. A program that provides the supervisor's services one by one adds `std.sys.Fs`. **On a server, `posthog.LogExceptions` no longer adds steps to exceptions:** for steps, provide `posthog.ExceptionSteps(client)` once for each request, in a `provide` of its own inside `posthog.Logs` and `posthog.Traces` |
| 0.14.0 | none | Needs Blood 0.0.27, which does not build the versions before: move to it in this step, not earlier. Add `source: .Blood` to every `Grant` for a Blood package, set `toolchain` to `"0.0.27"` where the manifest has it, and run `blood pkg update`. A program that depends on `tls` itself removes its grant for `tls`. `posthog.Live` and `posthog.native.Live` include `tls.Unaudited`. A program that provides `http.Client.Live` or `http.ClientFetch` without them also provides a `tls.Tls` layer |
| 0.15.0 | `to-0.15.0.rules` names the places | Run the rules with Blood 0.0.27 or 0.0.28: 0.0.29 and later do not build the versions 0.13.0 and 0.14.0. Move to a newer Blood after setting the tag. `posthog.otel` needs Blood 0.0.29 or later. `capture_span` takes a `posthog.SpanRecord`. For a span of the `otel` package, add the `posthog.otel` package and pass `posthog.otel.record(done)`. The grant for `["posthog", "otel"]` is no longer needed: remove it, and with `posthog.otel` name `otel` in `deps`. A program that provides the services one by one adds `posthog.ActiveSpan.None`. **`posthog.Traces`, `posthog.Logs`, `posthog.LogExceptions`, `posthog.ExceptionSteps` and `posthog.LogsFor` are gone: `posthog.Request` is the layer that sends `std.Log`.** Provide `posthog.Request(client, .{})` where one of the first four was, once where several were nested, and `posthog.Request(client, distinct_id: id, session_id: session)` in place of `posthog.LogsFor`. It does all of what they did, so say in the config what the program did not have before: `logs: posthog.LogsConfig { layer_enabled: false }` without `posthog.Logs`, `log_exceptions: false` without `posthog.LogExceptions` and `posthog.ExceptionSteps`, and no `traces` without `posthog.Traces`. On a server, provide it once for each request: where `posthog.LogExceptions` was around all of them, the exceptions now have steps, which would be those of every request together. A task that a request forks is now inside its first open span. The log underneath no longer gets `posthogDistinctId` and `sessionId` as fields. A `match` on `posthog.LossReason` without `_` needs an arm for `.SendInProgress`. A `flush` that stops waiting for the send of another task has that reason in `stopped`, instead of `.ShutdownCancelled`. A function that provides `posthog.TracingHeaders` and lists its services one by one adds `posthog.Reporter` and `posthog.ActiveSpan` to `needs`. **Entries such as `*.example.com` matched nothing before, and now send the headers to every subdomain**: check that all of them are yours. `tracestate` goes to `trace_propagation_targets` when the context has one. To send the `tracestate` of a caller, add the field `.Str("otel.trace_state", tracing.trace_state)` to the span that continues its trace, which `posthog.Request` does by itself. A program that provides the supervisor's services one by one adds `posthog.native.Terminal`, or `posthog.Terminal.None` to keep the program's stderr a pipe. With `posthog.web`: add `allow_callbacks: ["posthog_web_host"]` to its dependency, and copy the loader files again. `posthogInstance` flushes a client of `posthog.web.keep` by itself, so remove `app.background(handle, ms)`, unless another interval is wanted, and call `app.shutdown(handle)`. Remove the exports `posthog_web_tick` and `posthog_web_shutdown`, unless they provide a `Reporter` of the program. A function that calls `posthog.web.keep` and declares its needs adds `posthog.web.Browser` |

The two lines that a `BeforeSend` layer needs since 0.11.0 and 0.13.0, to send log records and spans as they are:

```blood
layer Keep: posthog.BeforeSend {
    fn before_send(move event: posthog.Event) -> Option<posthog.Event> { .Some(event) }
    fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> { .Some(log) }
    fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> { .Some(span) }
}
```

A layer that removes something from events has to remove it from log records and spans too, or it is sent there.
