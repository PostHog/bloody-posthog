# posthog.web

Runs the `posthog` package as WebAssembly, in browsers and in JavaScript runtimes such as Node. `posthog.js` and `posthog-async.js` in this folder load the module.

This is version 0.11.0. The documentation of this version is at <https://github.com/PostHog/bloody-posthog/tree/v0.11.0#readme>.

An export provides `posthog.web.Live` instead of `posthog.Live`.

## For coding agents

A skill teaches a coding agent to use this version of the SDK, with examples and a list of every public signature. It is the `skill` folder of the `posthog` package, which is installed next to this one. Copy it to where the agent reads skills, such as `.claude/skills/posthog`:

```sh
sdk=$(mktemp -d) &&
  git clone --depth 1 --branch v0.11.0 https://github.com/PostHog/bloody-posthog.git "$sdk" &&
  cp -R "$sdk/posthog/skill" .claude/skills/posthog
```

Without it, `blood map --sig --docs 'posthog.web.*'` lists what the package has.
