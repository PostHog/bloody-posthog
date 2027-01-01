import { posthogImports } from "/files/posthog.js";

onmessage = async ({ data }) => {
  let app;
  app = (await WebAssembly.instantiate(data.module, { env: posthogImports(() => app.memory, { env: data.env }) })).exports;
  app.__wasm_call_ctors?.();

  const text = (value) => {
    const bytes = new TextEncoder().encode(value);
    const pointer = app.blood_alloc(bytes.length, 16) >>> 0;
    new Uint8Array(app.memory.buffer, pointer, bytes.length).set(bytes);
    return [pointer, bytes.length];
  };
  postMessage({ sent: Boolean(app.print_receipt(...text(data.user), ...text(data.runId), BigInt(data.cents))) });
};
