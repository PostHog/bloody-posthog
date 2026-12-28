# Changelog

Every version is a Git tag, with a [GitHub release](https://github.com/PostHog/bloody-posthog/releases) of the same notes. While the version starts with `0`, a minor version can contain breaking changes.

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
