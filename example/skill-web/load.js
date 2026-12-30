// Copy posthog-instance.js, posthog-crash.js, posthog-async.js and posthog.js from web/ at the package version.
import { posthogInstance } from "./posthog-instance.js";

/** Pass the compiled WebAssembly.Module. Load once per page or once per server request. */
export async function load(module) {
  const app = await posthogInstance(module);
  return {
    checkout: async (token, host, user, amount) =>
      Boolean(await app.call("checkout", token, host, user, amount)),
  };
}
