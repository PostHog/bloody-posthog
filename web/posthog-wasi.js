// Node only. WASI Preview 1 supplies the runtime imports; the SDK uses JavaScript for HTTP.
import { WASI } from "node:wasi";
import { checkImports } from "./posthog.js";
import { posthogAsync } from "./posthog-async.js";

/**
 * Loads a Blood `wasm32-wasip1` cdylib in Node with JSPI, and returns `{ wrap }`.
 * @param {WebAssembly.Module} module the compiled module, not a WASI command with `_start`
 * @param {{ env?: Record<string, string> }} options `env` has the `POSTHOG_*` variables, and `OTEL_SERVICE_NAME`
 */
export async function posthogWasi(module, { env } = {}) {
  const wasi = new WASI({ version: "preview1" });
  const posthog = posthogAsync(() => instance.exports.memory, { env });
  checkImports(module, posthog.imports);
  const instance = await WebAssembly.instantiate(module, { ...wasi.getImportObject(), env: posthog.imports });
  wasi.initialize(instance);
  instance.exports.__wasm_call_ctors?.();
  return {
    /** Wraps a named export as a promise. Calls on this instance run one at a time. */
    wrap: (name) => posthog.wrap(instance.exports[name]),
  };
}
