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
