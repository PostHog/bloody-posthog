import { envValue, inBrowser } from "./posthog.js";

// scripts/release.sh sets it.
const LIB_VERSION = "0.15.0";
const REPORT_TIMEOUT_MS = 5000;

// The token and the report go over HTTPS, or stay on this machine.
function isSafe(url) {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" || (protocol === "http:" && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname));
}

// The one-based trap codes in Blood's freestanding WebAssembly runtime.
const traps = [
  "integer_overflow", "division_by_zero", "shift_out_of_bounds", "bounds_check",
  "requires_violation", "ensures_violation", "arena_out_of_memory", "step_budget_exceeded",
  "assertion_failed", "utf8_boundary", "heap_budget_exceeded", "callback_off_thread",
  "host_memory_limit", "host_depth_limit", "buffer_copy_budget_exceeded", "host_step_limit",
  "empty_read", "use_after_free", "double_free", "change_under_view", "deadlock",
];

function trapDetails(app, pointer) {
  if (!pointer || !app.memory || pointer + 16 > app.memory.buffer.byteLength) return {};
  // Four little-endian words: kind, expression, function id (or pointer), name length.
  const data = new DataView(app.memory.buffer, pointer, 16);
  const code = data.getUint32(0, true);
  if (!code) return {};
  const expression = data.getUint32(4, true);
  const details = { blood_trap_code: code };
  if (expression !== 0xffffffff) details.blood_expression_id = expression;
  if (!data.getUint32(12, true)) details.blood_function_id = data.getUint32(8, true);
  return details;
}

// The function in a symbol such as `blood$app_app.pay_1f2e..$9c0d..`: without its package, and without
// the hash of a specialization, which would make every build another issue.
function functionName(symbol) {
  return symbol.replace(/^(.+?)_(?=\1\.)/, "").replace(/_[0-9a-f]{16,}$/, "");
}

function crashProperties(error, details) {
  const code = details.blood_trap_code;
  const type = code === 255 ? "uncaught_failure" : traps[code - 1] ?? "WebAssembly.RuntimeError";
  const exception = {
    type, value: type,
    mechanism: { type: "trap", handled: false, synthetic: false, exception_id: 0 },
  };
  // Only Blood symbols, never the JS stack, arguments, URLs or raw error text.
  const frames = [];
  for (const line of (error.stack ?? "").split("\n", 129)) {
    const symbol = /blood\$([\w.]+)\$[0-9a-f]+/.exec(line)?.[1];
    if (!symbol) continue;
    const name = functionName(symbol);
    frames.push({ platform: "custom", lang: "blood", function: name, resolved: true, in_app: !/^(std|posthog)\./.test(name) });
  }
  if (frames.length) exception.stacktrace = { type: "raw", frames: frames.reverse() };
  return { $exception_list: [exception], $exception_level: "fatal", $exception_source: "blood.wasm", ...details };
}

/**
 * Run one call and send escaping Wasm traps to a separate host-side capture function.
 * Pass the instance's exports, a function that invokes the export and a capture(event, properties).
 * The original trap is rethrown. Discard the failed instance.
 */
export async function superviseWasm(app, run, capture) {
  const pointer = app.__blood_last_trap_ptr?.() >>> 0;
  try {
    return await run();
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      try {
        await capture("$exception", crashProperties(error, trapDetails(app, pointer)));
      } catch {
        // Reporting must not mask the crash.
      }
    }
    throw error;
  }
}

// A time-ordered UUID. `crypto.randomUUID` is missing on pages without HTTPS.
function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  new DataView(bytes.buffer).setBigUint64(0, (BigInt(Date.now()) << 16n) | 0x7000n | BigInt(((bytes[6] & 0x0f) << 8) | bytes[7]));
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

/**
 * Returns a `capture(event, properties)` for `superviseWasm` that sends the report to PostHog
 * itself, once and for at most five seconds, for which `superviseWasm` waits before it throws the
 * trap. It does not use the module, which a trap leaves broken. `distinctId` is the person, or a function that returns it. Without one the report has no
 * person. `projectToken` and `host` default to `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST` of `env`.
 * @param {{ projectToken?: string, host?: string, distinctId?: string | (() => string) }} options
 * @param {Record<string, string>} env
 */
export function crashReporter({ projectToken, host, distinctId } = {}, env = {}) {
  const token = (projectToken || envValue(env, "POSTHOG_PROJECT_TOKEN") || "").trim();
  const base = (host || envValue(env, "POSTHOG_HOST") || "https://us.i.posthog.com").trim().replace(/\/+$/, "");
  const release = envValue(env, "POSTHOG_RELEASE_ID")?.trim();
  const problem = !token || token.startsWith("phx_") ? "pass the project's `phc_...` token as `projectToken`"
    : !isSafe(base) ? "`host` must start with https://" : undefined;
  if (problem) console.warn(`posthog: traps are not reported: ${problem}`);
  return async (event, properties, { options = {}, sessionId } = {}) => {
    if (problem) return;
    try {
      const person = String((typeof distinctId === "function" ? distinctId() : distinctId) ?? "").trim();
      const now = new Date().toISOString();
      const id = uuid();
      const sdk = `posthog-blood/${LIB_VERSION}`;
      const answer = await fetch(`${base}/i/v1/analytics/events`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "PostHog-Sdk-Info": sdk,
          "PostHog-Request-Id": id,
          "PostHog-Attempt": "1",
          "PostHog-Request-Timestamp": now,
          ...(!inBrowser && { "User-Agent": sdk }),
        },
        body: JSON.stringify({
          created_at: now,
          batch: [{
            event,
            uuid: id,
            distinct_id: person || uuid(),
            ...(sessionId && { session_id: sessionId }),
            timestamp: now,
            options: person ? options : { process_person_profile: false },
            properties: {
              $lib: "posthog-blood",
              $lib_version: LIB_VERSION,
              $is_server: !inBrowser,
              ...(!inBrowser && { $geoip_disable: true }),
              ...(release && { $release_id: release }),
              ...properties,
            },
          }],
        }),
        // The token must not follow a redirect to another origin.
        redirect: "manual",
        signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
      });
      if (!answer.ok) console.warn(`posthog: a trap was not reported (http_${answer.status})`);
    } catch (error) {
      console.warn(`posthog: a trap was not reported (${error?.name ?? "error"})`);
    }
  };
}
