# posthog

The PostHog SDK for [Blood](https://github.com/anomalyco/blood): analytics events, feature flags and error tracking.

This is version 0.7.0. The documentation of this version is at <https://github.com/PostHog/bloody-posthog/tree/v0.7.0#readme>.

A `main` provides `posthog.Live`, and a test `posthog.Test`. Stack traces and crash reports are in the `posthog.native` package.

## For coding agents

A skill teaches a coding agent to use this version of the SDK, with examples and a list of every public signature. Copy it to where the agent reads skills, such as `.claude/skills/posthog`:

```sh
sdk=$(mktemp -d) &&
  git clone --depth 1 --branch v0.7.0 https://github.com/PostHog/bloody-posthog.git "$sdk" &&
  cp -R "$sdk/skills/posthog" .claude/skills/posthog
```

Without it, `blood map --sig --docs 'posthog.*'` lists what the package has.
