# posthog.native

Stack traces for errors on macOS and Linux, and crash reports on macOS, Linux and Windows, for the `posthog` package. It calls into the operating system, so it needs `allow_ffi`.

This is version 0.13.0. The documentation of this version is at <https://github.com/PostHog/bloody-posthog/tree/v0.13.0#readme>.

A `main` provides `posthog.native.Live` instead of `posthog.Live`.

## For coding agents

A skill teaches a coding agent to use this version of the SDK, with examples and a list of every public signature. It is the `skill` folder of the `posthog` package, which is installed next to this one. Copy it to where the agent reads skills, such as `.claude/skills/posthog`:

```sh
mkdir -p .claude/skills/posthog && cp -R "$(blood pkg info posthog | sed -n 's/^ *cached: //p')/skill/." .claude/skills/posthog && chmod -R u+w .claude/skills/posthog
```

Without it, `blood map --sig --docs 'posthog.native.*'` lists what the package has.
