// The browser functions behind the `posthog.web` package. Use it in a Web Worker: the SDK waits
// for each response, which would freeze a page.

const FAILED = -1;
const FAILED_TIMEOUT = -2;
const FAILED_URL = -3;

/**
 * The imports a module built with `posthog.web` needs, to spread into its `env`.
 * @param {() => WebAssembly.Memory} memory returns the module's exported memory
 */
export function posthogImports(memory) {
  if (typeof WorkerGlobalScope === "undefined") {
    throw new Error("posthog.web has to run in a Web Worker");
  }

  // Memory may grow between calls, which detaches older views.
  const view = (pointer, length) => new Uint8Array(memory().buffer, pointer >>> 0, length >>> 0);
  const text = (pointer, length) => new TextDecoder().decode(view(pointer, length));
  const pause = new Int32Array(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer);
  let responseHeaders = new Uint8Array();
  let responseBody = new Uint8Array();

  return {
    posthog_web_monotonic_ns: () => BigInt(Math.round(performance.now() * 1e6)),
    posthog_web_wall_ms: () => BigInt(Date.now()),
    posthog_web_zone_offset_s: (wallMs) => -new Date(Number(wallMs)).getTimezoneOffset() * 60,
    posthog_web_sleep_ms: (ms) => void Atomics.wait(pause, 0, 0, ms),
    posthog_web_random(pointer, length) {
      // getRandomValues fills at most 65536 bytes at a time.
      for (let at = 0; at < length; at += 65536) {
        crypto.getRandomValues(view(pointer + at, Math.min(65536, length - at)));
      }
    },
    posthog_web_warn: (pointer, length) => console.warn(text(pointer, length)),

    posthog_web_request(method, methodLen, url, urlLen, headers, headersLen, body, bodyLen, timeoutMs) {
      responseHeaders = responseBody = new Uint8Array();
      const xhr = new XMLHttpRequest();
      try {
        xhr.open(text(method, methodLen), text(url, urlLen), false);
      } catch {
        return FAILED_URL;
      }
      try {
        xhr.responseType = "arraybuffer";
        xhr.timeout = timeoutMs;
        for (const line of text(headers, headersLen).split("\n")) {
          const colon = line.indexOf(":");
          const name = line.slice(0, colon);
          // Browsers set their own User-Agent, and some log an error when a script tries to.
          if (colon > 0 && name.toLowerCase() !== "user-agent") {
            xhr.setRequestHeader(name, line.slice(colon + 1).trim());
          }
        }
        xhr.send(bodyLen ? view(body, bodyLen).slice() : null);
      } catch (error) {
        return error.name === "TimeoutError" ? FAILED_TIMEOUT : FAILED;
      }
      if (xhr.status === 0) return FAILED;
      responseHeaders = new TextEncoder().encode(xhr.getAllResponseHeaders());
      responseBody = new Uint8Array(xhr.response ?? 0);
      return xhr.status;
    },
    posthog_web_response_headers_len: () => responseHeaders.length,
    posthog_web_response_headers: (pointer, length) => view(pointer, length).set(responseHeaders),
    posthog_web_response_body_len: () => responseBody.length,
    posthog_web_response_body: (pointer, length) => view(pointer, length).set(responseBody),
  };
}
