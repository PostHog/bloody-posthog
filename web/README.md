# posthog.web

Runs the `posthog` package as WebAssembly, in browsers and in JavaScript runtimes such as Node. Copy the JavaScript files from the folder that `blood pkg info posthog.web` prints. For JSPI, use `posthog-instance.js`, `posthog-crash.js`, `posthog-async.js` and `posthog.js` together. `posthogInstance(module)` gives each concurrent request its own memory. A browser Web Worker without JSPI can use `posthog.js` alone. For a WASI Preview 1 library (`wasm32-wasip1`), use `posthog-wasi.js`, `posthog-async.js` and `posthog.js` in Node 24 or later. Both targets need JavaScript for HTTP.

This is version 0.15.0. The documentation of this version is at <https://github.com/PostHog/bloody-posthog/tree/v0.15.0#readme>.

An export provides `posthog.web.Live` instead of `posthog.Live`.

## For coding agents

A skill teaches a coding agent to use this version of the SDK, with examples and a list of every public signature. It is the `skill` folder of the `posthog` package, which is installed next to this one. Copy it to where the agent reads skills, such as `.claude/skills/posthog`:

```sh
mkdir -p .claude/skills/posthog && cp -R "$(blood pkg info posthog | sed -n 's/^ *cached: //p')/skill/." .claude/skills/posthog && chmod -R u+w .claude/skills/posthog
```

Without it, `blood map --sig --docs 'posthog.web.*'` lists what the package has.
