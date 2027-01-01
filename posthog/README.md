# posthog

The PostHog SDK for [Blood](https://github.com/anomalyco/blood): analytics events, feature flags and error tracking.

This is version 0.15.1. The documentation of this version is at <https://github.com/PostHog/bloody-posthog/tree/v0.15.1#readme>.

A `main` provides `posthog.Live`, and a test `posthog.Test`. Stack traces and crash reports are in the `posthog.native` package.

## For coding agents

The [`skill`](skill/SKILL.md) folder next to this file teaches a coding agent to use this version of the SDK, with examples and a list of every public signature. It comes with the package, so it is always the one of the installed version. Copy the folder to where the agent reads skills, such as `.claude/skills/posthog`, or read `skill/SKILL.md` where it is.

`blood pkg info posthog` prints this folder as `cached:`, so from the program that installed the package:

```sh
mkdir -p .claude/skills/posthog && cp -R "$(blood pkg info posthog | sed -n 's/^ *cached: //p')/skill/." .claude/skills/posthog && chmod -R u+w .claude/skills/posthog
```

`blood map --sig --docs 'posthog.*'` lists what the package has.
