# Changelog

Every version is a Git tag, with a [GitHub release](https://github.com/PostHog/bloody-posthog/releases) of the same notes. While the version starts with `0`, a minor version can contain breaking changes.

## 0.15.1 - 2027-01-01

- Fixed: on Linux, crashes that `posthog-supervise` reports no longer lose the addresses that PostHog needs to show files and lines. Before, some reports had only the names of the functions, because the SDK could read where the program was loaded before Linux had written it down.
- Docs: a server on Linux has to open its signals before `posthog.run`, or `docker stop` loses what is queued.

## 0.15.0 - 2027-01-01

- Added: the `posthog.Request(client, tracing)` layer sends what a program does with `std.Log`. It sends its logs and spans, makes exceptions of `std.Log.error` with the steps before them, links all of it to the person and the session, and continues the trace of the caller. Tasks that the request forks are included. Around what is not a request, it is `posthog.Request(client, .{})`.
- Removed: the `posthog.Traces`, `posthog.Logs`, `posthog.LogExceptions`, `posthog.ExceptionSteps` and `posthog.LogsFor` layers, and `posthog.LogContext`. `posthog.Request` does what they did, so there is one way to do it and no order to get wrong.
- Added: `layer_enabled` in `posthog.LogsConfig` and `log_exceptions` in the config, both `true`. With `false`, `posthog.Request` sends no log records, or makes no exceptions and steps of `std.Log`.
- Added: the `posthog.Redact(["email"])` layer removes values by name from events, log records, spans and exception steps, also inside lists and objects.
- Added: `client.add_span_event` and `client.set_span_error` add events and what went wrong to an open `std.Log` span, without the `otel` package.
- Added: `posthog.SpanRecord.new(name, start, end)` describes a span with times of your own for `client.capture_span`, and `posthog.new_span_context()` makes ids for it.
- Added: `redirects` in `posthog.TracingHeadersConfig` follows redirects and checks the host of each, so that the headers do not reach another host.
- Added: `TestSpan.links`.
- Changed: `client.capture_span` takes a `posthog.SpanRecord` instead of an `otel.SpanData`. The new `posthog.otel` package turns one into the other: `client.capture_span(posthog.otel.record(done))`.
- Changed: the `posthog` package no longer depends on Blood's `otel` package, and needs one grant less. Spans are sent as JSON instead of Protobuf.
- Changed: `posthog.Services` has a new service, `posthog.ActiveSpan`, which tells the span that a forked task belongs to. `posthog.Live`, `posthog.native.Live`, `posthog.web.Live` and `posthog.Test` provide it.
- Changed: in `before_send_span`, an attribute that is a list or an object is that value, not its JSON text. It is still sent as text.
- Fixed: a record of `std.Log` that is sent no longer arrives twice when a log such as `log.Stderr` prints it inside `posthog.LogsStdio`, or when a request is inside another one of the same client.
- Fixed: inside `posthog.LogSpan`, an exception that a forked task captures and a request that it sends through `posthog.TracingHeaders` have the span. Before, only `std.Log` had it.
- Docs: a `BeforeSend` layer can end with `..` to leave operations to the layer underneath, and `blood pkg add --dry-run` prints the grants.
- Changed: **breaking** for programs with `posthog.web`. Its dependency needs `allow_callbacks: ["posthog_web_host"]`, also in programs that keep no client. `blood pkg lock` and `check-install.sh` print the line.
- Changed: `posthogInstance` flushes a client of `posthog.web.keep` by itself: at its `flush_interval_ms` of events, logs and spans, at once when a queue is full, and when the page is hidden. `capture` no longer waits for the network then. The exports `posthog_web_tick` and `posthog_web_shutdown` are needed only for a `Reporter` of your own. `app.background(handle, ms)` still sets another interval, which has no default any more.
- Added: `app.flush()` and `app.shutdown()` of `posthogInstance`, for example for `ctx.waitUntil` on Cloudflare Workers.
- Added: `posthogPool(module, { size })` runs concurrent calls on instances of their own, and replaces an instance after a trap.
- Added: `posthogInstance(module, { posthogJs })` and `posthog.web.Page`, which has the person, session, groups and flags of the posthog-js on the page. posthog-js reports the flags that are read this way. While the person has opted out, or posthog-js has not loaded, nothing is captured: `posthog.web.Live` has a `BeforeSend` layer for this, `posthog.web.Consent`, that does nothing without `posthogJs`.
- Added: `client.start_host_flush()`, `client.next_flush_ms()` and `client.flush_due()`, for other hosts that run the timer.
- Added: `posthogInstance(module, { env })` gives a WebAssembly module the variables that native programs read from the environment, such as `POSTHOG_PROJECT_TOKEN`. `posthogWasi`, `posthogAsync` and `posthogImports` take it too. Only the variables that the SDK reads reach the module.
- Added: `posthogInstance(module, { crashReports })` has the loader report escaping traps itself, for the person and session of `posthogJs` when it has one. `captureCrash`, for a client of your own, stays.
- Changed: loader files that are older than the module fail with an error that says so and names the missing imports. Copy them from the folder that `blood pkg info posthog.web` prints.
- Fixed: functions in WebAssembly trap reports have their own name: `app.pay` instead of `app_app.pay` or, for generic functions, a name that changed with every build. Existing issues for traps can therefore get a new fingerprint. Functions of the SDK no longer count as in-app.
- Added: `flags.detach()` gives a copy of evaluated flags that does not borrow the client, and `client.attach_flags(kept)` makes it readable again without a request. With them, flags evaluated before `posthog.run` can be read inside it, kept in a struct or returned from a function.
- Added: the W3C `tracestate`. `posthog.TracingContext.read` keeps it as `trace_state`, and `posthog.TracingHeaders` passes it on with the `traceparent` of the same trace. To send it with your spans, give the span that continues the trace the field `.Str("otel.trace_state", tracing.trace_state)`; the spans inside it inherit it. `posthog.Request` does this by itself. `TestSpan.trace_state` has it in tests.
- Added: `*.example.com` in `tracing_headers` and `trace_propagation_targets` is every subdomain of `example.com`, and `https://*.example.com:8443` those with that scheme and port. Hosts without `*.` still match exactly. Every subdomain then gets the headers, so use it only when all of them are yours.
- Added: `Reporter.warn` names the hosts of `posthog.TracingHeaders` that can match no request, such as `*.com` or `https://api.example.com` in `tracing_headers`, the first time that a client has any.
- Changed: the `posthog.TracingHeaders` layer needs `posthog.Reporter` and `posthog.ActiveSpan`.
- Fixed: a `flush` that stops waiting for the send of another task, for example because the request is slow, reports `stopped: .Some(.SendInProgress)`. Before, it reported `.ShutdownCancelled`, although nothing was cancelled. The other request keeps running, and what is queued stays queued. A flush whose own task was cancelled still reports `.ShutdownCancelled`.
- Added: `posthog.CrashSteps(client, crash)` makes the `std.Log` records of a single-user program steps of its crash report. Provide it inside `supervise_with_context`. It needs a client with `runtime: .Some(.Client)`.
- Changed: on macOS and Linux, a program run by `supervise` or `posthog-supervise` has a terminal as its stderr when the supervisor has one. Before, it was always a pipe, so programs turned their colors off. On Windows it still is.
- Added: on Linux, `supervise` and `posthog-supervise` report an `OutOfMemory` when the kernel kills the whole control group, as Kubernetes asks for by default, if they run as root with `CAP_SYS_RESOURCE`. They then lower their own `oom_score_adj` to -1000, but not that of the program. See "Out of memory" in the README.
- Fixed: on Linux 5.2 and later, a process that runs out of memory in a control group below the program's no longer counts as a kill of the program.
- Changed: `posthog.SupervisorServices` includes the new `posthog.Terminal`.
- Changed: the SDK is built and tested with Blood 0.0.30. It still works with 0.0.27 and 0.0.28, except for `posthog.otel`, which needs 0.0.29 or later. SDK 0.13.0 and 0.14.0 do not build with Blood 0.0.29 or later.
- Added: `posthog.otel.record` keeps the mixed and nested lists that attributes of the `otel` package can have since Blood 0.0.29.
- Docs: why a full queue drops new events and spans, but the oldest log records.

To upgrade:

- Move to this version before you move to Blood 0.0.29 or later, and run `to-0.15.0.rules` before that too.
- If the program passes spans of the `otel` package to `client.capture_span`, add the `posthog.otel` package at the tag of `posthog`, and write `client.capture_span(posthog.otel.record(done))`.
- Remove `Grant { via: ["posthog", "otel"], .. }`. Blood ignores it.
- If the program provides the services one by one, add `posthog.ActiveSpan.None`.
- Provide `posthog.Request(client, .{})` where `posthog.Traces`, `posthog.Logs`, `posthog.LogExceptions` or `posthog.ExceptionSteps` was, once where several were nested. In place of `posthog.LogsFor(distinct_id: id)`, provide `posthog.Request(client, distinct_id: id)`.
- `posthog.Request` does all of what those layers did. To keep what the program sent before, set `logs: posthog.LogsConfig { layer_enabled: false }` if it had no `posthog.Logs`, and `log_exceptions: false` if it had neither `posthog.LogExceptions` nor `posthog.ExceptionSteps`. Without `traces` in the config no spans are sent, as before.
- On a server, provide `posthog.Request` once for each request. One layer around all requests gives every exception the steps of all of them.
- A task that a request forks is now inside the first open span of the request. Before, it was in no span without `posthog.LogSpan`.

- Add an arm for `.SendInProgress` to a `match` on `posthog.LossReason` without `_`.
- If the program compares `FlushReport.stopped` with `.ShutdownCancelled` to notice a flush that gave up behind another one, compare it with `.SendInProgress`.
- Add `posthog.Reporter` and `posthog.ActiveSpan` to the `needs` of a function that provides `posthog.TracingHeaders` and lists its services one by one. With `posthog.Services` nothing changes.
- Check entries that already have a `*.`: they matched nothing before, and now send the person and the session to every subdomain. The hosts in `trace_propagation_targets` now get the `tracestate` that `posthog.TracingContext.read` found.
- With `posthog.web`, add `allow_callbacks: ["posthog_web_host"]` next to `allow_ffi: true` in its dependency, and copy the loader files again.
- If a function of yours calls `posthog.web.keep` and declares `needs { posthog.Services }`, add `posthog.web.Browser` to it.
- If the program provides the services of `supervise` one by one, instead of `posthog.native.Live`, add `posthog.native.Terminal`, or `posthog.Terminal.None` to keep the program's stderr a pipe.

`posthog/skill/migrations/to-0.15.0.rules` lists the places in the program.

## 0.14.0 - 2026-12-30

- Added: a client without `traces` in its config warns once when the program uses the `posthog.Traces` layer or `client.capture_span` with it: `spans are not sent, because the client has no traces`. Before, nothing said why no span arrived. A disabled client stays silent.
- Changed: the rule files for `blood rewrite` moved from `migrations/to-X.Y.Z.blood` to `posthog/skill/migrations/to-X.Y.Z.rules`, so that an installed package has them. The skill's new `references/upgrading.md` says how to run them, and what each version changed.
- Changed: `check-install.sh` names a `posthog` dependency of another version than its own instead of giving it this version's advice, and a `posthog.native` or `posthog.web` dependency at another tag than `posthog`.
- Added: the skill's `references/api.txt` lists the functions of the JavaScript loaders of `posthog.web`.
- Docs: the skill has a table of the layers and where to provide each, a request with its trace, logs and exception steps in the example program, how to check that spans and exceptions arrived, and the compiler errors `provider_cycle` for `posthog.ExceptionSteps` and `type_mismatch` for a `posthog.LogContext` passed to `client.logger`.
- Docs: `blood pkg info posthog` prints the folder of the installed package, where its skill is. The READMEs copy the skill from there.
- Fixed: on Windows, `posthog-supervise` sends only the file name of the program as `program`. Before, it sent the whole path, which can contain the name of a person.
- Changed: the SDK is built and tested with Blood 0.0.27, and no longer works with 0.0.26, whose `otel` and `tls` packages are different.
- Changed: `posthog.Live` and `posthog.native.Live` include `tls.Unaudited`, because Blood 0.0.27 has a program choose its TLS. It is the TLS written in Blood that they used before without naming it. A `main` that provides one of them does not change. If you provide `http.Client.Live` or `http.ClientFetch` without them, provide a `tls.Tls` layer too.

To upgrade:

- Add `source: .Blood` to every `Grant` for a Blood package, as in `Grant { via: ["posthog", "otel"], source: .Blood, caps: [.Clock, .Env, .Random] }`. Blood 0.0.27 refuses a grant without it, and 0.0.26 one with it. `posthog/skill/scripts/check-install.sh` names the grants that lack it.
- If the program depends on `tls` itself, remove its grant for `tls`.
- Set `toolchain`, if you have it, to `"0.0.27"`, and run `blood pkg update`.

## 0.13.0 - 2026-12-30

- Changed: on servers (the default), `LogExceptions` still reports errors but no longer shares log steps across requests. To include steps, provide `posthog.ExceptionSteps(client)` once per request. Single-user clients keep their existing behavior.
- Added: provide `posthog.LogSpan(span.context())` around a fork to carry its trace into child tasks.
- Added: `posthog.log_float` preserves NaN and infinities in nested log attributes. Exception properties and steps now preserve non-finite `std.Log` fields as text too.
- Fixed: a custom HTTP client waiting for a task that flushes the same client can no longer block forever with `request_capture_timeout_ms: 0`. After about 16 seconds without progress the competing flush stops, not the request.
- Added: `posthog.native.Test` records real stack traces without sending requests. `supervise_with_context` lets single-user programs on macOS and Linux include an explicit user and steps in fatal reports.
- Added: `posthog-supervise` can match uploaded symbols on macOS and Linux when it can read the child program's image and load address.
- Added: `posthogInstance` runs concurrent WebAssembly requests in separate instances, flushes a retained client on a host timer and can report escaping traps through an independent host callback. Node 24 and later can also run WASI Preview 1 libraries with JSPI and `posthog-wasi.js`.
- Docs: flags evaluated before `with_background_flush` can be read inside it. Evaluate inside `run` instead when it takes ownership of the client.
- Added: on Linux, `supervise` and `posthog-supervise` report a program that the kernel killed because memory ran out, as a fatal `OutOfMemory` exception. A `SIGKILL` for another reason is still not reported, unless another process of the same control group ran out of memory just before. It takes control groups v2, and a kernel that does not kill the whole group: Kubernetes asks for that by default. See "Out of memory" in the README.
- Changed: `posthog.SupervisorServices` includes `std.sys.Fs`, and `posthog.native.StackTrace` needs it too. A `main` that provides `posthog.native.Live` does not change. If you wire these services individually, add `std.sys.Fs`.
- Fixed: at shutdown, a client counts the whole time that it waited for its background flush. Where timers run late, as on Windows, it could wait a little longer than `shutdown_timeout_ms`.
- Added: tracing headers, which link the events, logs and errors of several services. `posthog.TracingContext.read` takes the person, the session and the trace from a request (`X-POSTHOG-DISTINCT-ID`, `X-POSTHOG-SESSION-ID` and the W3C `traceparent`), and `Event.with_tracing` puts them on an event. The `posthog.TracingHeaders` layer sends the headers to the hosts that you list, and to none without a list.
- Added: an exception that is captured inside a `std.Log` span of the `posthog.Traces`, `posthog.Logs` or `posthog.LogExceptions` layer has `$trace_id` and `$span_id`.
- Changed: `posthog.LogExceptions` gives a `std.Log` span its ids when the log underneath keeps no spans, as `posthog.Logs` does.
- Added: the `posthog.LogsStdio` layer sends what a program prints through `std.sys.Stdio` to PostHog's Logs, one record for each line, and still prints it. `posthog.StdioLogs` sets the level of stdout and stderr, or leaves one out.
- Added: distributed tracing. With `traces: .Some(posthog.TracesConfig {})` in the config, the `posthog.Traces` layer sends the spans of `std.Log` to PostHog, with their parents, status and fields, and `client.capture_span` sends spans of Blood's `otel` package. Log records of `posthog.Logs` have the ids of the span around them, and `posthog.LogsFor` links spans to a person and a session.
- Added: `FlushReport.spans`, `client.span_counts()`, `Test.spans`, `Test.lost_spans` and the `lost_spans` operation of `Reporter`, which a layer can leave out.
- Changed: the SDK depends on Blood's `otel` package, and needs one more grant. See "To upgrade" below.
- Changed: every `BeforeSend` layer has to have `before_send_span`, so that one which redacts events and logs does not send the names and attributes of spans as they are.
- Changed: `LossReason` has a new case, `.TooManyOpenSpans`. A `match` without `_` needs an arm for it.
- Changed: `is_complete` of a flush report is `false` when a span was lost.
- Changed: the SDK is built and tested with Blood 0.0.26, and no longer works with 0.0.25, whose `otel` package is different.
- Fixed: `migrations/to-0.7.0.blood` runs with Blood 0.0.26, which refused its patterns. It still runs with 0.0.25.
- Added: `supervise` and `posthog-supervise` report traps, crashes and uncaught failures on Windows. Before, they ran the program there and reported nothing. A program that already calls `supervise` now starts a second copy of itself on Windows, as it does on macOS and Linux.
- Fixed: a program that captures errors with `posthog.native.Live` builds for Linux with musl, such as Alpine. Before, linking failed with `undefined symbol: backtrace`.
- Added: stack traces of caught errors on Linux with musl.

To upgrade:

- Add `Grant { via: ["posthog", "otel"], caps: [.Clock, .Env, .Random] }` to `grants`, unless the program depends on `otel` itself, and run `blood pkg lock`. `posthog/skill/scripts/check-install.sh` prints the line when it is missing.
- Add `fn before_send_span(move span: posthog.SpanRecord) -> Option<posthog.SpanRecord> { .Some(span) }` to each `BeforeSend` layer, or remove from the span what the layer removes from events. `blood rewrite migrations/to-0.13.0.blood` lists them.

## 0.12.0 - 2026-12-29

- Changed: `client.logger` takes a `posthog.LoggerContext`, which has the `flags` and `trace` that `LogContext` had in 0.11.0. `LogContext` is for `posthog.LogsFor` and has the person and the session only. A call with named settings, such as `client.logger(distinct_id: id)`, does not change. Replace `LogContext { .. }` with `LoggerContext { .. }` where it is passed to `client.logger`.

## 0.11.0 - 2026-12-29

This version changes parts of logs, which 0.10.0 added. See "To upgrade" below.

- Changed: `capture_log` and the functions of a logger return a `posthog.LogCaptured`: `.Queued`, or why the record is not sent (`.Disabled`, `.Blank`, `.Dropped`, `.RateLimited`).
- Changed: every `BeforeSend` layer has to have `before_send_log`. Before, a layer that redacted events sent the text of log records as it was, without a word.
- Changed: the `posthog.Log` layer, which makes exceptions of errors, is `posthog.LogExceptions`. Its name was one letter from `posthog.Logs`, which sends logs.
- Changed: `LogsConfig.min_level` is `layer_min_level`, because it is for the `posthog.Logs` layer only.
- Added: `client.log_counts()` has the log records sent, lost and queued since the client was made. Its `lost` includes those that a full queue or the rate limit dropped.
- Added: a client without `logs.service_name` takes the name from `OTEL_SERVICE_NAME`. Without both, the first record is a warning that the name is `unknown_service`.
- Added: a logger carries the flags and the trace of a request: `client.logger(distinct_id: id, flags: flags.enabled_keys(), trace: .Some(span))`.
- Added: `Test.lost_logs` returns the lost log records, as a count for each reason. `TestLog` has `timestamp` and `trace_flags`.
- Added: with `debug`, there is a line for each log record that is queued, and for one without text.
- Fixed: a program that sends no logs no longer reads the version of the operating system.

**To upgrade:** `blood rewrite migrations/to-0.11.0.blood --apply` renames `posthog.Log`, and lists the places that need a change by hand:

- Add `fn before_send_log(move log: posthog.LogRecord) -> Option<posthog.LogRecord> { .Some(log) }` to each `BeforeSend` layer, or remove from the record what the layer removes from events.
- Write `let _ = client.capture_log(..)` and `let _ = logger.info(..)` where the call is the last line of a block.
- Rename `min_level` to `layer_min_level`.

`migrations/to-0.10.0.blood` is new too. It lists what 0.10.0 changed for a program that provides the services one by one, or that matches on `LossReason`.

## 0.10.0 - 2026-12-29

- Added: logs. `client.logger(distinct_id: ..)` has a function for each level, `client.capture_log` takes a `LogRecord` with attributes, a person, a session, flags and a trace, and the `posthog.Logs` layer sends what the program logs with `std.Log`, with the trace of the `std.Log` span around it. The `posthog.LogsFor` layer links those records to a person and a session. They arrive in PostHog's Logs. See `LogsConfig` for the service name, the queue and the rate limit.
- Added: `BeforeSend` has a `before_send_log` operation, which a layer can leave out. A layer that redacts events does not see logs without it.
- Added: `flush` and `shutdown` send logs too, and `FlushReport.logs` has their counts. `is_complete` is `false` when a log record was lost.
- Added: `Reporter` has a `lost_logs` operation, which gets the number of lost log records and the reason. A layer can leave it out, and `warn` then gets a line.
- Added: `Test.logs` returns the log records that arrived.
- Added: `flags.is_enabled("payments", default_value: true)` answers `true` for a flag without a value, such as during an outage. A flag that PostHog evaluated keeps its own answer.
- Changed: `posthog.Services` has a new service, `posthog.OsInfo`, which tells the version of the operating system for logs. `posthog.Live`, `posthog.native.Live`, `posthog.web.Live` and `posthog.Test` provide it. A program that provides the services one by one adds `posthog.OsInfo.Files`, or `posthog.OsInfo.None`.
- Changed: `LossReason` has a new case, `.RateLimited`. A `match` without `_` needs an arm for it.

## 0.9.0 - 2026-12-29

This version changes how a client gets its project token. See "To upgrade" below.

- Changed: the project token is a setting like the others, `project_token`, and has a name: `posthog.Client.new(project_token: token)`. `posthog.Client.new(flush_at: 20)` now changes a setting and takes the token from `POSTHOG_PROJECT_TOKEN`. `supervise` and `supervise_program` take it the same way.
- Changed: an event that a full queue refuses reaches `Reporter.lost`, with the reason `.QueueFull`. Stderr still has one line for as long as the queue stays full.
- Changed: the skill moved from `skills/posthog` to `posthog/skill`. It is now part of the `posthog` package, so an installed package has the skill of its own version.
- Added: `migrations/to-0.9.0.blood` rewrites `posthog.Client.new(token)`, and names the other calls to change.

To upgrade:

- While the program still builds with 0.8.0, run `blood rewrite to-0.9.0.rules --apply` with [to-0.9.0.rules](posthog/skill/migrations/to-0.9.0.rules).
- Replace `posthog.Client.new(token, host: host)` with `posthog.Client.new(project_token: token, host: host)`, and `posthog.Client.new("", flush_at: 20)` with `posthog.Client.new(flush_at: 20)`.
- Replace `posthog.supervise(token) { .. }` with `posthog.supervise(project_token: token) { .. }`, or with `posthog.supervise() { .. }` for the token of the environment.
- A `Reporter` layer that counts lost events now also counts those that a full queue refuses.
- Copy the skill from `posthog/skill`.

## 0.8.0 - 2026-12-28

- Added: `skills/posthog/references/api.txt` lists every public signature, field and variant. CI fails when it is not current.
- Added: `migrations/to-0.7.0.blood` rewrites a program written for 0.6.3. See "To upgrade" under 0.7.0.
- Added: each package has a `README.md`, which says where the skill of its version is.
- Added: documentation comments on everything public that had none.
- Changed: a `flush` that starts while another task sends a batch no longer counts the events of that batch that were accepted or refused before it began.
- Changed: `check-install.sh` no longer accepts the SDK as a dependency of the tests alone, nor workspace grants through `http` when no member depends on it.
- Removed: `posthog.CAPTURE_PATH` and `posthog.FLAGS_PATH`, which were public by accident.
- Removed: `posthog.native.Dyld`, `posthog.native.Glibc` and `posthog.native.Posix` from the public API. `posthog.native.Live` still provides them. A test that provided `posthog.native.Environment` by itself writes a layer for `posthog.Environment` instead.

## 0.7.0 - 2026-12-28

This version changes what `capture`, `flush` and `shutdown` return, and moves stack traces and crash reports to a package of their own. See "To upgrade" below.

- Added: `posthog.run(client) { client => .. }` flushes in the background while its block runs and shuts the client down when it ends.
- Added: without a token or a `host` in the code, a client reads `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST`, so `posthog.Client.new()` is enough. `supervise` does the same.
- Added: `debug: true`, or `POSTHOG_DEBUG=1` in the environment, writes every request and its answer to stderr. `Reporter` has a `debug` operation for it, which a layer of your own can leave out.
- Added: `posthog.Test`, which a test provides instead of `posthog.Live`. It answers the SDK's requests in memory, gives flags the values of `Test.set_flag`, and returns the events that arrived from `Test.events`.
- Added: `flags.error()` says why an evaluation has no flags, as a `FlagsError`.
- Added: `runtime: .Some(.Client)` in the config, for what `POSTHOG_RUNTIME=client` does.
- Added: `skills/posthog/scripts/check-install.sh` prints the lines that a `package.blood` is missing.
- Changed: `capture` and `capture_exception` return a `Captured` instead of an `Option<str>`: `.Queued { uuid }`, `.Disabled`, `.Dropped` or `.Refused { reason }`.
- Changed: `flush` and `shutdown` return a `FlushReport` with the events that were sent, lost and left queued.
- Changed: `LostEvent.reason` is a `LossReason` instead of text. `reason.code()` is the text it was, and `reason.hint()` says what to change.
- Changed: the lines on stderr end with what to change, when the reason has one fix.
- Changed: the `posthog` package no longer needs `allow_ffi`. Stack traces and `supervise` moved to the `posthog.native` package, which does. `posthog.Live` reports errors with their type and message.
- Removed: `StackTrace.Live`, `Dyld` and `Glibc` from the `posthog` package. They are `posthog.native.StackTrace`, `posthog.native.Dyld` and `posthog.native.Glibc`.

To upgrade:

- While the program still builds with 0.6.3, run `blood rewrite to-0.7.0.rules --apply` with [to-0.7.0.rules](posthog/skill/migrations/to-0.7.0.rules). It replaces `.is_some()` and `.is_none()` on a capture, and names the places that the steps below are about.
- Remove `allow_ffi: true` from the `posthog` dependency.
- For stack traces or `supervise`, add the `posthog.native` dependency from the README and provide `posthog.native.Live` instead of `posthog.Live`. Without it, a program that calls `supervise` no longer compiles.
- Replace `client.capture(..).is_some()` with `.is_queued()`, and other uses of the result with `.uuid()`.
- Where `client.flush()` or `client.shutdown()` is the last line of a block, write `let _ = client.flush()`.
- In a `Reporter` layer, replace `e.reason` with `e.reason.code()`, or `match` on it.
- A program that passes no `host` now uses `POSTHOG_HOST` when its environment has one. Pass `host` in code to keep the US default.
- `Config {}.host` is empty instead of the US address. Read `posthog.DEFAULT_HOST` for that.

## 0.6.3 - 2026-12-28

- Fixed: a flush gives up on a send that is stuck because its HTTP client waits for that same flush in another task. The events stay queued.
- Added: a skill in `skills/posthog` that teaches coding agents to use the SDK.

## 0.6.2 - 2026-12-28

- Fixed: a custom clock or HTTP client that captures or flushes during a send no longer makes the SDK wait for itself forever.

## 0.6.1 - 2026-12-28

- Fixed: overlapping flag reads could report one read twice.
- Fixed: the last background flush keeps to `shutdown_timeout_ms`, and what it has no time for stays queued.
- Fixed: a nested `with_background_flush` delivers its events before it ends.
- Fixed: a cancelled send no longer loses its events when its request fails.
- Fixed: a clock that logs through `posthog.Log` no longer hangs.
- Fixed: `posthog-supervise` no longer reports a crash twice for a program that supervises itself and wrote to stderr first.

## 0.6.0 - 2026-12-28

- Added: `posthog.Log` captures `std.Log` errors as exceptions, with the records that led to them.
- Added: `posthog-supervise` reports the crashes of any Blood program without changing it.
- Added: crash reports show the function, file and line of a trap without uploaded symbols.
- Added: `shutdown_timeout_ms` limits how long `shutdown` takes.
- Changed: during an outage a flush stops after one lost batch and keeps the other events queued. Automatic flushes then wait up to 30 seconds.
- Changed: an event without a distinct id stays without a person profile, even when a default turns person profiles on.
- Changed: outside browsers, the WebAssembly build follows redirects only within the same origin.
- Fixed: nested background flushes no longer deadlock.
- Fixed: events left by a cancelled flush are reported as lost at shutdown.
- Fixed: a very large `flush_interval_ms` no longer ends the program.
- Fixed: a queue that flag reads filled no longer refuses every event.
- Fixed: `SIGUSR1` on Linux is no longer reported as a crash.
- Fixed: a process that a crashed program left behind no longer holds up its report.
- Fixed: `BeforeSend` can change an exception and return a new one.
- Fixed: browser service workers count as browsers.

## 0.5.1 - 2026-12-27

- Added: `POSTHOG_RUNTIME=client` for programs that run on a person's own device.
- Fixed: flags limited to servers were missing in every program, and Node got those of browsers.
- Fixed: events from browsers no longer say that they come from a server.

## 0.5.0 - 2026-12-27

- Added: `posthog-async.js` runs the WebAssembly build in browser pages, Node, Bun, Deno and Cloudflare Workers.

## 0.4.0 - 2026-12-27

- Added: the `posthog.web` package, which runs the SDK as WebAssembly in a browser's Web Worker.

## 0.3.0 - 2026-12-27

- Added: stack traces on Linux with glibc.
- Fixed: a crash that an emulator turns into an exit status is reported.

## 0.2.0 - 2026-12-27

- Added: error tracking. `capture_exception` and `Event.exception` send caught errors with a stack trace, and `supervise` reports traps, crashes and uncaught failures.
- Added: `Event.identify`, `Event.alias` and `Event.group_identify`.
- Changed: reading a flag only queues its event and never waits for the network.

## 0.1.0 - 2026-12-27

- Added: event capture through capture v1, with batching, retries, gzip, default properties and `BeforeSend`.
- Added: feature flags through `/flags/?v=4`.
