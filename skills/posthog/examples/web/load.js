// Loads the module in a browser page, Node 24 or later, Bun, Deno or Cloudflare Workers.
// `posthog-async.js` and `posthog.js` come from `web/` in the SDK, at the version of the package.
import { posthogAsync } from "./posthog-async.js";

/** @param {WebAssembly.Module} module */
export async function load(module) {
  let app;
  const posthog = posthogAsync(() => app.memory);
  app = (await WebAssembly.instantiate(module, { env: posthog.imports })).exports;
  app.__wasm_call_ctors?.();

  // A `[u8]` parameter is a pointer and a length.
  const pass = (text) => {
    const bytes = new TextEncoder().encode(text);
    const pointer = app.blood_alloc(bytes.length, 16) >>> 0;
    new Uint8Array(app.memory.buffer, pointer, bytes.length).set(bytes);
    return [pointer, bytes.length];
  };

  const checkout = posthog.wrap(app.checkout);
  return {
    checkout: async (token, host, user, amount) =>
      Boolean(await checkout(...pass(token), ...pass(host), ...pass(user), amount)),
  };
}
