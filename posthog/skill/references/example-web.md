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
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.14.0", path: "posthog" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
        }
        Dep {
            name: "posthog.web"
            source: .Git { url: "https://github.com/PostHog/bloody-posthog.git", tag: "v0.14.0", path: "web" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
            allow_ffi: true
            allow_callbacks: ["posthog_web_host"]
        }
    ]
    ffi: Ffi { symbols: ["checkout"] }
    grants: [
        Grant { via: ["posthog", "http"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["posthog", "http", "schedule"], source: .Blood, caps: [.Clock] }
        Grant { via: ["posthog", "http", "tls"], source: .Blood, caps: [.Fs] }
        Grant { via: ["posthog", "http", "tls.io"], source: .Blood, caps: [.Fs, .Net] }
        Grant { via: ["posthog", "otel"], source: .Blood, caps: [.Clock, .Env, .Random] }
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
// Copy posthog-instance.js, posthog-crash.js, posthog-async.js and posthog.js from the folder that
// `blood pkg info posthog.web` prints.
import { posthogInstance } from "./posthog-instance.js";

/** Pass the compiled WebAssembly.Module. Load once per page or once per server request. */
export async function load(module) {
  const app = await posthogInstance(module);
  return {
    checkout: async (token, host, user, amount) =>
      Boolean(await app.call("checkout", token, host, user, amount)),
  };
}
```
