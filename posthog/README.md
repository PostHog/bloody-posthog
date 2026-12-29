# posthog

The PostHog SDK for [Blood](https://github.com/anomalyco/blood): analytics events, feature flags and error tracking.

This is version 0.11.0. The documentation of this version is at <https://github.com/PostHog/bloody-posthog/tree/v0.11.0#readme>.

A `main` provides `posthog.Live`, and a test `posthog.Test`. Stack traces and crash reports are in the `posthog.native` package.

## For coding agents

The [`skill`](skill/SKILL.md) folder next to this file teaches a coding agent to use this version of the SDK, with examples and a list of every public signature. It comes with the package, so it is always the one of the installed version. Copy the folder to where the agent reads skills, such as `.claude/skills/posthog`, or read `skill/SKILL.md` where it is.

From a checkout of the repository at this version:

```sh
sdk=$(mktemp -d) &&
  git clone --depth 1 --branch v0.11.0 https://github.com/PostHog/bloody-posthog.git "$sdk" &&
  cp -R "$sdk/posthog/skill" .claude/skills/posthog
```

`blood map --sig --docs 'posthog.*'` lists what the package has.
