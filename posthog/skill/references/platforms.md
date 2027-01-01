# Platforms

## macOS and Linux

Everything works. Stack traces and crash reports need the `posthog.native` package: see [error-tracking.md](error-tracking.md#stack-traces-and-crashes-need-posthognative). Stack traces on Linux also need a build with `--symbols`: see [error-tracking.md](error-tracking.md#readable-stack-traces).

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
    source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.14.0", path: "web" }
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    allow_ffi: true
    allow_callbacks: ["posthog_web_host"]
}
```

`allow_ffi` is for its calls into JavaScript, `allow_callbacks` for the one function that JavaScript calls to flush a kept client. Do not add `posthog.native`.

Provide `posthog.web.Live` in each export, instead of `posthog.Live`, and name every export in `package.blood`: `ffi: Ffi { symbols: ["checkout"] }`. [example-web.md](example-web.md) has the whole module.

Build with Clang and `wasm-ld` from LLVM 18 or later. Apple's own tools have no `wasm-ld`. Copy the loader files from the installed package, again after every upgrade. Files that are too old fail with an error that names what they lack:

```sh
cp "$(blood pkg info posthog.web | sed -n 's/^ *cached: //p')"/*.js . && chmod u+w posthog*.js
```

### Freestanding WebAssembly

```sh
blood build app --release --emit cdylib --target wasm32-unknown-unknown -o app.wasm
```

| Runs in | Loader | Needs |
|---|---|---|
| Browser page, Node 24+, Bun, Deno, Cloudflare Workers | `posthog-instance.js`, `posthog-crash.js`, `posthog-async.js` and `posthog.js` | JSPI: check that `WebAssembly.Suspending` is a function |
| A browser's Web Worker | `posthog.js` alone | nothing, so it also works in browsers without JSPI |

`posthog.js` alone throws outside a Web Worker. For a website that must support every browser, use the Web Worker.

With JSPI, compile once and use `const app = await posthogInstance(module)` from `posthog-instance.js`. Calls on one instance take turns: even the allocator cannot enter while an export waits for the network. After a trap, discard the instance. For concurrent requests on a server, `const pool = posthogPool(module, { size: 8 })` from the same file has the same `call`, runs each on a free instance and replaces one that trapped. Its exports shut their client down before they return: `posthog.web.keep` returns zero in a pool. On Cloudflare Workers, make an instance for each request instead.

- `await app.call("checkout", token, host, user, amount)` copies strings and `Uint8Array`s as `[u8]` and frees them afterwards. Pass scalars directly. Match the export's signature; never accept arbitrary export names or pointers from a user.
- If you use `posthogAsync` directly instead, wrap every SDK export with the same `posthog.wrap` and `await` it. The wrapper does not serialize your own `blood_alloc` and `blood_free` calls.

### WASI Preview 1 on Node

Build a library, not a WASI command with `_start`:

```sh
blood build app --release --emit cdylib --target wasm32-wasip1 -o app.wasm
```

- Use Node 24+ with JSPI. `node:wasi` is experimental. A standalone WASI runtime is not enough: `posthog.web.Live` still uses JavaScript's `fetch` for HTTP.
- Blood exports no `blood_alloc` on this target. Use scalar arguments, for example `pub fn checkout_by_id(user: u32)`, with `checkout_by_id` in `@export` and `ffi.symbols`. Build the distinct id (`"user-$user"`) and set the project token inside Blood.
- It uses `posthog-wasi.js`, `posthog-async.js` and `posthog.js`. Wrap each export by name on the same instance and await it. Calls run one at a time.

```js
import { readFile } from "node:fs/promises";
import { posthogWasi } from "./posthog-wasi.js";

const module = await WebAssembly.compile(await readFile("app.wasm"));
const app = await posthogWasi(module);
const checkout = app.wrap("checkout_by_id");
await checkout(42);
```

### What is different

- `run` and `with_background_flush` have no timer. **To keep a client between calls**, return `posthog.web.keep(move client)` from an export and borrow it in others with `std.hot.try_with_box<posthog.Client, bool>(handle, { client => .. }) ?? false`. The `posthogInstance` then flushes it at its `flush_interval_ms` and `flush_at`, and when the page is hidden. `capture` does not wait for the network. `await app.flush()` sends now, `await app.shutdown()` sends the rest and releases the client: call it before the program ends. On Cloudflare Workers use an instance for each request with `ctx.waitUntil(app.shutdown())`. Other loaders do not flush: call `client.shutdown()` in the export.
- **There is no environment.** Pass the variables to the loader: `posthogInstance(module, { env: { POSTHOG_PROJECT_TOKEN: token, POSTHOG_HOST: host } })`, also `POSTHOG_DEBUG`, `POSTHOG_RELEASE_ID`, `POSTHOG_RUNTIME` and `OTEL_SERVICE_NAME`. Others do not reach the module, so `process.env` is safe to pass. Or pass the token and host as arguments to `Client.new`. With neither it sends nothing. The runtime, client or server, is detected.
- In a browser set `disable_geoip: false`, since requests come from the person's own address. On Node and other servers leave the default.
- The project token is visible to visitors, which is fine for `phc_...` and never for `phx_...`.
- Caught errors have a type and message, but no stack trace. For an escaping trap use `posthogInstance(module, { crashReports: { projectToken, host, distinctId } })`, or `crashReports: true` with the token in `env`. The loader sends a fatal `$exception` and rethrows the trap, after at most five seconds. With `posthogJs` the report has its session, and its person when there is no `distinctId`. Discard the instance. `captureCrash: (name, props) => analytics.capture(name, props)` reports through a client of your own instead. Build with `--symbols` for function names in the report.
- The warnings go to `console.warn` instead of stderr.
- In a page, any redirect of the host fails. Point `host` at the final address.
- **With `posthog-js` on the same page**, pass it: `posthogInstance(module, { posthogJs: posthog })`. In each export, `let page = posthog.web.Page.current()` has its person, session and groups: `client.capture(page.event("Paid"))`, or `page.link(event)` for an event you have. `page.is_enabled(key)`, `page.flag(key)` and `page.flag_payload(key)` read its flags without a request, and posthog-js reports the read. Do not also call `evaluate_flags` for them. Nothing is captured after an opt-out or before posthog-js has loaded. A `BeforeSend` layer of your own has to check `posthog.web.is_capturing()` itself. Without `posthogJs` nothing is shared. For autocapture, replay and surveys, use `posthog-js`.
