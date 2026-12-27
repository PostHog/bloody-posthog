import { posthogImports } from "./posthog.js";

onmessage = async ({ data }) => {
  let app;
  const module = await WebAssembly.compileStreaming(fetch("app.wasm"));
  app = (await WebAssembly.instantiate(module, { env: posthogImports(() => app.memory) })).exports;
  app.__wasm_call_ctors?.();

  const args = [data.token, data.host, data.user, data.runId].flatMap((value) => {
    const bytes = new TextEncoder().encode(value);
    const pointer = app.blood_alloc(bytes.length, 16) >>> 0;
    new Uint8Array(app.memory.buffer, pointer, bytes.length).set(bytes);
    return [pointer, bytes.length];
  });
  postMessage({ newCheckout: Boolean(app.checkout(...args)) });
};
