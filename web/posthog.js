// The browser functions behind the `posthog.web` package. Use it in a Web Worker: the SDK waits
// for each response, which would freeze a page. `posthog-async.js` runs in more places.

export const FAILED = -1;
export const FAILED_TIMEOUT = -2;
export const FAILED_URL = -3;

// Browsers have XMLHttpRequest, except in service workers, which still call themselves Mozilla.
// Node, Bun, Deno and Cloudflare do neither.
export const inBrowser = typeof XMLHttpRequest !== "undefined"
  || Boolean(globalThis.navigator?.userAgent?.startsWith("Mozilla/"));

/** Reads the module's memory, which may grow between calls and then detaches older views. */
export function access(memory) {
  const view = (pointer, length) => new Uint8Array(memory().buffer, pointer >>> 0, length >>> 0);
  return { view, text: (pointer, length) => new TextDecoder().decode(view(pointer, length)) };
}

/** The request the module describes. */
export function readRequest(memory, [method, methodLen, url, urlLen, headers, headersLen, body, bodyLen, timeoutMs]) {
  const { view, text } = access(memory);
  const lines = text(headers, headersLen).split("\n").filter(Boolean);
  return {
    method: text(method, methodLen),
    url: text(url, urlLen),
    headers: lines.map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]),
    body: bodyLen ? view(body, bodyLen).slice() : null,
    timeoutMs,
  };
}

/** The imports that do not wait. `response` holds the latest response's encoded headers and body. */
export function sharedImports(memory, response) {
  const { view, text } = access(memory);
  return {
    posthog_web_monotonic_ns: () => BigInt(Math.round(performance.now() * 1e6)),
    posthog_web_wall_ms: () => BigInt(Date.now()),
    posthog_web_zone_offset_s: (wallMs) => -new Date(Number(wallMs)).getTimezoneOffset() * 60,
    posthog_web_random(pointer, length) {
      // getRandomValues fills at most 65536 bytes at a time.
      for (let at = 0; at < length; at += 65536) {
        crypto.getRandomValues(view(pointer + at, Math.min(65536, length - at)));
      }
    },
    posthog_web_warn: (pointer, length) => console.warn(text(pointer, length)),
    posthog_web_in_browser: () => Number(inBrowser),
    posthog_web_response_headers_len: () => response.headers.length,
    posthog_web_response_headers: (pointer, length) => view(pointer, length).set(response.headers),
    posthog_web_response_body_len: () => response.body.length,
    posthog_web_response_body: (pointer, length) => view(pointer, length).set(response.body),
  };
}

/**
 * The imports a module built with `posthog.web` needs, to spread into its `env`.
 * @param {() => WebAssembly.Memory} memory returns the module's exported memory
 */
export function posthogImports(memory) {
  if (typeof WorkerGlobalScope === "undefined" || typeof XMLHttpRequest === "undefined") {
    throw new Error("posthog.js has to run in a browser's Web Worker; use posthog-async.js elsewhere");
  }

  const pause = new Int32Array(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer);
  const response = { headers: new Uint8Array(), body: new Uint8Array() };

  return {
    ...sharedImports(memory, response),
    posthog_web_sleep_ms: (ms) => void Atomics.wait(pause, 0, 0, ms),
    posthog_web_request(...args) {
      const { method, url, headers, body, timeoutMs } = readRequest(memory, args);
      response.headers = response.body = new Uint8Array();
      const xhr = new XMLHttpRequest();
      try {
        xhr.open(method, url, false);
      } catch {
        return FAILED_URL;
      }
      try {
        xhr.responseType = "arraybuffer";
        xhr.timeout = timeoutMs;
        for (const [name, value] of headers) {
          // Browsers set their own User-Agent, and some log an error when a script tries to.
          if (name.toLowerCase() !== "user-agent") xhr.setRequestHeader(name, value);
        }
        xhr.send(body);
      } catch (error) {
        return error.name === "TimeoutError" ? FAILED_TIMEOUT : FAILED;
      }
      if (xhr.status === 0) return FAILED;
      response.headers = new TextEncoder().encode(xhr.getAllResponseHeaders());
      response.body = new Uint8Array(xhr.response ?? 0);
      return xhr.status;
    },
  };
}
