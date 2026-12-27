// Runs the cases through `posthog-async.js`, in a page or any other runtime.
import { posthogAsync } from "./posthog-async.js";

export async function runCases(module, names, host) {
  let app;
  const posthog = posthogAsync(() => app.memory);
  app = (await WebAssembly.instantiate(module, { env: posthog.imports })).exports;
  app.__wasm_call_ctors?.();
  const runCase = posthog.wrap(app.run_case);
  const pass = (value) => {
    const bytes = new TextEncoder().encode(value);
    const pointer = app.blood_alloc(bytes.length, 16) >>> 0;
    new Uint8Array(app.memory.buffer, pointer, bytes.length).set(bytes);
    return [pointer, bytes.length];
  };
  const run = (name) => runCase(...pass(name), ...pass(host));

  const results = {};
  for (const name of names) {
    try {
      results[name] = (await run(name)) ? "ok" : "failed";
    } catch (error) {
      results[name] = String(error);
    }
  }
  // The slower call was made first, so it has to end first.
  const ended = [];
  const passed = await Promise.all(["timeout", "headers"].map((name) => run(name).finally(() => ended.push(name))));
  results["overlapping calls take turns"] = passed.every(Boolean) && ended.join() === "timeout,headers" ? "ok" : `failed: ${ended}`;
  return results;
}
