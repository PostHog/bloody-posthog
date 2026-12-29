# Platforms

## macOS and Linux

Everything works. Stack traces and crash reports need the `posthog.native` package: see [error-tracking.md](error-tracking.md#stack-traces-and-crashes-need-posthognative). Stack traces on Linux also need glibc and a build with `--symbols`: see [error-tracking.md](error-tracking.md#readable-stack-traces).

A desktop app or command-line tool on a person's own device is a client, not a server:

- Set `disable_geoip: false` for the person's location.
- The project token is public, so it may be in the binary. Never put a personal API key (`phx_...`) there.
- Set `runtime: .Some(.Client)`, for client flags: `posthog.Client.new(project_token: token, disable_geoip: false, runtime: .Some(.Client))`. `POSTHOG_RUNTIME=client` in the environment does the same for a client without the field.

## Windows

Events and flags work in full. For errors:

- Caught errors have a type and message, but no stack trace. PostHog cannot read PDB files yet.
- `supervise` reports traps, crashes and uncaught failures, with the `posthog.native` package. The report has the function, file and line of a trap. Other functions need a build with `--symbols` and its PDB file next to the program.

## WebAssembly

Add `posthog.web` next to `posthog`, at the same tag. The `grants` stay the same:

```blood
Dep {
    name: "posthog.web"
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.12.0", path: "web" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    allow_ffi: true
}
```

`allow_ffi` is for its calls into JavaScript. Do not add `posthog.native`.

Provide `posthog.web.Live` in each export, instead of `posthog.Live`, and name every export in `package.blood`: `ffi: Ffi { symbols: ["checkout"] }`. [example-web.md](example-web.md) has the whole module.

Build with Clang and `wasm-ld` from LLVM 18 or later. Apple's own tools have no `wasm-ld`:

```sh
blood build app --release --emit cdylib --target wasm32-unknown-unknown -o app.wasm
```

The target has to be `wasm32-unknown-unknown`. WASI builds have no network.

### Pick a loader

Copy it from [`web/`](https://github.com/PostHog/bloody-posthog/tree/v0.12.0/web) at the tag of the package. A loader of another version may miss imports.

| Runs in | Loader | Needs |
|---|---|---|
| Browser page, Node 24+, Bun, Deno, Cloudflare Workers | `posthog-async.js` with `posthog.js` beside it | JSPI: check that `WebAssembly.Suspending` is a function |
| A browser's Web Worker | `posthog.js` alone | nothing, so it also works in browsers without JSPI |

`posthog.js` alone throws outside a Web Worker. For a website that must support every browser, use the Web Worker.

With `posthog-async.js`:

- Wrap **every** export that uses the SDK with `posthog.wrap`, and `await` it. An unwrapped export throws a `SuspendError` at the first request.
- Use one `posthogAsync` for each instance of the module.
- Calls on one instance run one at a time. On a server, create an instance for each request, or one slow request holds up the rest.
- Text arguments are a pointer and a length. Allocate them with `blood_alloc` and release them with `blood_free` once the call has ended: see `withTexts` in [example-web.md](example-web.md#loadjs).

### What is different

- **Nothing is sent in the background.** `run` and `with_background_flush` send when the queue is full and when their block ends, never on a timer. Use `run`, or call `flush` or `shutdown`, in every export that captures: what is queued when the page closes is lost.
- **There are no environment variables.** Pass the token and host as arguments to `Client.new`: without a token it sends nothing, and `POSTHOG_DEBUG` and `POSTHOG_RELEASE_ID` have no effect. Use `debug: true` instead. The runtime, client or server, is detected.
- In a browser set `disable_geoip: false`, since requests come from the person's own address. On Node and other servers leave the default.
- The project token is visible to visitors, which is fine for `phc_...` and never for `phx_...`.
- Caught errors have a type and message, but no stack trace. There is no `supervise`: a trap reaches JavaScript as a `WebAssembly.RuntimeError`, which this SDK does not report.
- The warnings go to `console.warn` instead of stderr.
- In a page, any redirect of the host fails. Point `host` at the final address.
- The SDK does not share an id, session or flags with `posthog-js` on the same page. Pass `posthog.get_distinct_id()` from JavaScript to connect them. If the page already has `posthog-js`, prefer it for autocapture, replay and surveys.
