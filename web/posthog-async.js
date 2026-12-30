// Runs a module built with the `posthog.web` package anywhere with `fetch` and JSPI, which lets
// WebAssembly wait for a promise: Node, Bun, Deno, Cloudflare Workers and browser pages.

import { FAILED, FAILED_TIMEOUT, FAILED_URL, inBrowser, readRequest, sharedImports } from "./posthog.js";

/**
 * Create one for each instance of the module.
 * @param {() => WebAssembly.Memory} memory returns the module's exported memory
 * @param {{ env?: Record<string, string> }} host `env` has the `POSTHOG_*` variables, and `OTEL_SERVICE_NAME`
 */
export function posthogAsync(memory, host = {}) {
  if (typeof WebAssembly.Suspending !== "function") {
    throw new Error("this runtime has no JSPI (WebAssembly.Suspending), which posthog-async.js needs");
  }

  const response = { headers: new Uint8Array(), body: new Uint8Array() };
  let last = Promise.resolve();

  // A page that is being closed only finishes requests with `keepalive`, whose bodies may have 64 KiB.
  const outlivesPage = (body) => globalThis.document?.visibilityState === "hidden" && (body?.length ?? 0) <= 60_000;

  async function request(...args) {
    const { method, url, headers, body, timeoutMs } = readRequest(memory, args);
    response.headers = response.body = new Uint8Array();
    if (!URL.canParse(url)) return FAILED_URL;
    try {
      const answer = await fetch(url, {
        method,
        // Browsers set their own User-Agent.
        headers: headers.filter(([name]) => !inBrowser || name.toLowerCase() !== "user-agent"),
        body,
        // The SDK follows redirects itself, and only within the same origin. A browser hides where
        // they lead, so there they fail.
        redirect: "manual",
        ...(outlivesPage(body) && { keepalive: true }),
        signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      if (answer.type === "opaqueredirect") return FAILED;
      const content = new Uint8Array(await answer.arrayBuffer());
      response.headers = new TextEncoder().encode([...answer.headers].map((h) => h.join(": ")).join("\n"));
      response.body = content;
      return answer.status;
    } catch (error) {
      return error.name === "TimeoutError" ? FAILED_TIMEOUT : FAILED;
    }
  }

  return {
    /** The imports the module needs, to spread into its `env`. */
    imports: {
      ...sharedImports(memory, response, host),
      posthog_web_sleep_ms: new WebAssembly.Suspending((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      posthog_web_request: new WebAssembly.Suspending(request),
    },
    /**
     * Makes an exported function return a promise. The functions of one instance run one at a time,
     * because paused calls would share the module's one stack.
     */
    wrap(exported) {
      const run = WebAssembly.promising(exported);
      return (...args) => {
        const result = last.then(() => run(...args));
        last = result.catch(() => {});
        return result;
      };
    },
  };
}
