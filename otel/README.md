# posthog.otel

Turns the spans of Blood's `otel` package into records for `client.capture_span` of the `posthog` package. A program needs it only when it makes spans with `otel`: those of `std.Log`, and records with times of your own, need `posthog` alone.

This is version 0.15.0. The documentation of this version is at <https://github.com/PostHog/bloody-posthog/tree/v0.15.0#readme>.

```blood
if span.finish_now() is .Some(done) { let _ = client.capture_span(posthog.otel.record(done)) }
```

## For coding agents

A skill teaches a coding agent to use this version of the SDK, with examples and a list of every public signature. It is the `skill` folder of the `posthog` package, which is installed next to this one. Copy it to where the agent reads skills, such as `.claude/skills/posthog`:

```sh
mkdir -p .claude/skills/posthog && cp -R "$(blood pkg info posthog | sed -n 's/^ *cached: //p')/skill/." .claude/skills/posthog && chmod -R u+w .claude/skills/posthog
```

Without it, `blood map --sig --docs 'posthog.otel.*'` lists what the package has.
