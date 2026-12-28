# Platforms

## macOS and Linux

Everything works. Stack traces on Linux need glibc and a build with `--symbols`: see [error-tracking.md](error-tracking.md#readable-stack-traces).

A desktop app or command-line tool on a person's own device is a client, not a server:

- Set `disable_geoip: false` for the person's location.
- The project token is public, so it may be in the binary. Never put a personal API key (`phx_...`) there.
- Set `POSTHOG_RUNTIME=client` in its environment, for client flags. There is no config field for it. An app that people start themselves can answer it from a layer, provided inside `posthog.Live` around `Client.new`:

```blood
layer OnDevice: std.sys.Env needs { std.sys.Env } {
    fn var(name: str) -> Option<str> {
        if name == "POSTHOG_RUNTIME" { return .Some("client") }
        std.sys.Env.var(name)
    }
    ..
}
```

## Windows

Events and flags work in full. For errors:

- Caught errors have a type and message, but no stack trace. PostHog cannot read PDB files yet.
- `supervise` runs the block without watching it, so traps, crashes and uncaught failures are not reported. The same code still builds and runs, so tell the user that crash reports are missing there.

## WebAssembly

Add `posthog.web` next to `posthog`, at the same tag. The `grants` stay the same:

```blood
Dep {
    name: "posthog.web"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.6.2", path: "web" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    allow_ffi: true
}
```

Provide `posthog.web.Live` in each export, instead of `posthog.Live`, and name every export in `package.blood`: `ffi: Ffi { symbols: ["checkout"] }`. [examples/web](../examples/web) has the whole module.

Build with Clang and `wasm-ld` from LLVM 18 or later. Apple's own tools have no `wasm-ld`:

```sh
blood build app --release --emit cdylib --target wasm32-unknown-unknown -o app.wasm
```

The target has to be `wasm32-unknown-unknown`. WASI builds have no network.

### Pick a loader

Copy it from [`web/`](https://github.com/PostHog/bloody-posthog/tree/v0.6.2/web) at the tag of the package. A loader of another version may miss imports.

| Runs in | Loader | Needs |
|---|---|---|
| Browser page, Node 24+, Bun, Deno, Cloudflare Workers | `posthog-async.js` with `posthog.js` beside it | JSPI: check that `WebAssembly.Suspending` is a function |
| A browser's Web Worker | `posthog.js` alone | nothing, so it also works in browsers without JSPI |

`posthog.js` alone throws outside a Web Worker. For a website that must support every browser, use the Web Worker.

With `posthog-async.js`:

- Wrap **every** export that uses the SDK with `posthog.wrap`, and `await` it. An unwrapped export throws a `SuspendError` at the first request.
- Use one `posthogAsync` for each instance of the module.
- Calls on one instance run one at a time. On a server, create an instance for each request, or one slow request holds up the rest.
- Text arguments are a pointer and a length. Allocate them with `blood_alloc` and release them with `blood_free` once the call has ended: see `withTexts` in [examples/web/load.js](../examples/web/load.js).

### What is different

- **Nothing is sent in the background.** `with_background_flush` sends when the queue is full and when its block ends, never on a timer. Call `flush` or `shutdown` in every export that captures: what is queued when the page closes is lost.
- **There are no environment variables.** Pass the token and host as arguments. `POSTHOG_RELEASE_ID` has no effect. The runtime, client or server, is detected.
- In a browser set `disable_geoip: false`, since requests come from the person's own address. On Node and other servers leave the default.
- The project token is visible to visitors, which is fine for `phc_...` and never for `phx_...`.
- Caught errors have a type and message, but no stack trace. There is no `supervise`: a trap reaches JavaScript as a `WebAssembly.RuntimeError`, which this SDK does not report.
- The warnings go to `console.warn` instead of stderr.
- In a page, any redirect of the host fails. Point `host` at the final address.
- The SDK does not share an id, session or flags with `posthog-js` on the same page. Pass `posthog.get_distinct_id()` from JavaScript to connect them. If the page already has `posthog-js`, prefer it for autocapture, replay and surveys.
