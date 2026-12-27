import { posthogImports } from "./posthog.js";

onmessage = async ({ data: { names, host } }) => {
  let app;
  const module = await WebAssembly.compileStreaming(fetch("cases.wasm"));
  app = (await WebAssembly.instantiate(module, { env: posthogImports(() => app.memory) })).exports;
  app.__wasm_call_ctors?.();
  const pass = (value) => {
    const bytes = new TextEncoder().encode(value);
    const pointer = app.blood_alloc(bytes.length, 16) >>> 0;
    new Uint8Array(app.memory.buffer, pointer, bytes.length).set(bytes);
    return [pointer, bytes.length];
  };
  const results = {};
  for (const name of names) {
    try {
      results[name] = app.run_case(...pass(name), ...pass(host)) ? "ok" : "failed";
    } catch (error) {
      results[name] = String(error);
    }
  }
  postMessage(results);
};
