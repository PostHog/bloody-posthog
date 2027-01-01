// The browser functions behind the `posthog.web` package. Use it in a Web Worker: the SDK waits
// for each response, which would freeze a page. `posthog-async.js` runs in more places.

export const FAILED = -1;
export const FAILED_TIMEOUT = -2;
export const FAILED_URL = -3;

// Browsers have XMLHttpRequest, except in service workers, which still call themselves Mozilla.
// Node, Bun, Deno and Cloudflare do neither.
export const inBrowser = typeof XMLHttpRequest !== "undefined"
  || Boolean(globalThis.navigator?.userAgent?.startsWith("Mozilla/"));

// What the SDK reads from `env`. Nothing else in it reaches the module, so `process.env` is safe to pass.
const ENV_NAMES = [
  "POSTHOG_PROJECT_TOKEN", "POSTHOG_HOST", "POSTHOG_DEBUG", "POSTHOG_RELEASE_ID", "POSTHOG_RUNTIME", "OTEL_SERVICE_NAME",
];

/** A variable of `env` that the SDK may read, or undefined when it is missing or blank. */
export function envValue(env, name) {
  return (ENV_NAMES.includes(name) && String(env?.[name] ?? "").trim()) || undefined;
}

/** Throws an error that says what to do when `module` needs an import that these loader files lack. */
export function checkImports(module, imports) {
  const missing = WebAssembly.Module.imports(module)
    .filter((entry) => entry.module === "env" && entry.name.startsWith("posthog_web_") && !(entry.name in imports));
  if (!missing.length) return;
  throw new Error(`the PostHog loader files are of another version than the module's posthog.web package, and lack ${
    missing.map((entry) => entry.name).join(", ")}: copy them again from the folder that \`blood pkg info posthog.web\` prints`);
}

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

// What the module asks the host for, by the numbers in host.blood.
const ASK_ENV = 1;
const ASK_PAGE = 2;
const ASK_CAPTURING = 3;
const ASK_FLAG = 4;
const ASK_FLAG_PAYLOAD = 5;

/**
 * The imports that do not wait. `response` holds the latest response's encoded headers and body,
 * and `host` what the module may ask for: `{ env, keep, page }`.
 */
export function sharedImports(memory, response, host = {}) {
  const { view, text } = access(memory);
  let answer = new Uint8Array();
  const answers = {
    [ASK_ENV]: (name) => envValue(host.env, name),
    [ASK_PAGE]: () => host.page?.context(),
    [ASK_CAPTURING]: () => host.page?.capturing(),
    [ASK_FLAG]: (key) => host.page?.flag(key),
    [ASK_FLAG_PAYLOAD]: (key) => host.page?.payload(key),
  };
  return {
    // The length of the answer in bytes, or -1 for none.
    posthog_web_ask(kind, pointer, length) {
      const found = answers[kind]?.(text(pointer, length));
      if (typeof found !== "string") return -1;
      answer = new TextEncoder().encode(found);
      return answer.length;
    },
    posthog_web_keep: (handle) => host.keep?.(handle) ?? 0,
    posthog_web_answer: (pointer, length) => view(pointer, length).set(answer),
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
 * @param {{ env?: Record<string, string> }} options `env` has the `POSTHOG_*` variables, and `OTEL_SERVICE_NAME`
 */
export function posthogImports(memory, { env } = {}) {
  if (typeof WorkerGlobalScope === "undefined" || typeof XMLHttpRequest === "undefined") {
    throw new Error("posthog.js has to run in a browser's Web Worker; use posthog-async.js elsewhere");
  }

  const pause = new Int32Array(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer);
  const response = { headers: new Uint8Array(), body: new Uint8Array() };

  return {
    ...sharedImports(memory, response, { env }),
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
