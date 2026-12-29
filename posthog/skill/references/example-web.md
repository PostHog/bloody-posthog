# A WebAssembly module

A module with analytics, feature flags and caught errors, and the JavaScript that loads it.

Written by scripts/examples.sh from `example/skill-web`, which CI builds.

## package.blood

```blood
Package {
    name: "app"
    deps: [
        Dep {
            name: "posthog"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.12.0", path: "posthog" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
        }
        Dep {
            name: "posthog.web"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.12.0", path: "web" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
            allow_ffi: true
        }
    ]
    ffi: Ffi { symbols: ["checkout"] }
    grants: [
        Grant { via: ["posthog", "http"], caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["posthog", "http", "schedule"], caps: [.Clock] }
        Grant { via: ["posthog", "http", "tls"], caps: [.Fs] }
        Grant { via: ["posthog", "http", "tls.io"], caps: [.Fs, .Net] }
        Grant { via: ["posthog", "otel"], caps: [.Clock, .Env, .Random] }
    ]
}
```

## main.blood

```blood
/// A WebAssembly module with analytics, feature flags and caught errors.
///
///     blood build app --release --emit cdylib --target wasm32-unknown-unknown -o app.wasm
namespace app

@derive(Copy, Show)
enum PayError { Declined { code: u32 } }

fn pay(amount: u32) fails { PayError } {
    if amount == 0 { fail .Declined { code: 51 } }
}

/// Returns whether the person got the new checkout. The token and host are arguments because
/// WebAssembly has no environment variables.
@export("checkout")
pub fn checkout(token: [u8], host: [u8], user: [u8], amount: u32) -> bool {
    provide { posthog.web.Live } {
        let user_id = std.text.from_utf8_lossy(user)
        // In a browser `disable_geoip: false` locates the person. Leave it out on a server.
        let client = posthog.Client.new(project_token: std.text.from_utf8_lossy(token), host: std.text.from_utf8_lossy(host), disable_geoip: false)
        // Sends everything before the export returns.
        defer client.shutdown()
        let flags = client.evaluate_flags(posthog.FlagContext.new(user_id))
        let is_new = flags.is_enabled("new-checkout")
        try { pay(amount)? } catch {
            e => {
                let _ = client.capture_exception(e, user_id)
                return is_new
            },
        }
        let _ = client.capture(posthog.Event.new(user_id, "Checked Out").with("amount", amount).with_flags(flags))
        is_new
    }
}
```

## load.js

```js
// Loads the module in a browser page, Node 24 or later, Bun, Deno or Cloudflare Workers.
// `posthog-async.js` and `posthog.js` come from `web/` in the SDK, at the version of the package.
import { posthogAsync } from "./posthog-async.js";

/** @param {WebAssembly.Module} module */
export async function load(module) {
  let app;
  const posthog = posthogAsync(() => app.memory);
  app = (await WebAssembly.instantiate(module, { env: posthog.imports })).exports;
  app.__wasm_call_ctors?.();

  const checkout = posthog.wrap(app.checkout);

  /** Calls `run` with a pointer and a length for each text, which is what a `[u8]` parameter takes. */
  async function withTexts(texts, run) {
    const buffers = [];
    try {
      for (const text of texts) {
        const bytes = new TextEncoder().encode(text);
        const pointer = app.blood_alloc(bytes.length, 16) >>> 0;
        if (pointer === 0 && bytes.length > 0) throw new Error("the module is out of memory");
        buffers.push([pointer, bytes.length]);
        new Uint8Array(app.memory.buffer, pointer, bytes.length).set(bytes);
      }
      return await run(...buffers.flat());
    } finally {
      for (const [pointer, length] of buffers) if (pointer !== 0) app.blood_free(pointer, length);
    }
  }

  return {
    checkout: async (token, host, user, amount) =>
      Boolean(await withTexts([token, host, user], (...args) => checkout(...args, amount))),
  };
}
```
