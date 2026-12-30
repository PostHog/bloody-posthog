// A JSPI host for Blood exports. One compiled module can back several independent instances.
import { checkImports } from "./posthog.js";
import { crashReporter, superviseWasm } from "./posthog-crash.js";
import { posthogAsync } from "./posthog-async.js";

function snapshot(value) {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (["number", "bigint", "boolean"].includes(typeof value)) return value;
  throw new TypeError("expected a scalar, string or Uint8Array for a Blood argument");
}

// posthog-js names a visitor so in its cookieless mode, where nobody has an id.
const COOKIELESS = "$posthog_cookieless";

// What the module may read of the page's posthog-js, as text. Nothing here may throw, because an
// exception inside an import leaves the module broken.
function pageOf(source) {
  const attempt = (read, otherwise) => {
    try {
      const posthog = typeof source === "function" ? source() : source;
      return posthog?.__loaded ? read(posthog) : otherwise;
    } catch {
      return otherwise;
    }
  };
  const isCapturing = (posthog) => Boolean(posthog.is_capturing?.() ?? !posthog.has_opted_out_capturing());
  const json = (value) => (value === undefined || value === null ? undefined : JSON.stringify(value));

  // As posthog-js decides whether its own events create a person.
  function hasProfile(posthog, groups) {
    const { person_profiles: when } = posthog.config;
    if (when === "never") return false;
    if (when === "always") return true;
    return posthog.get_property("$user_state") === "identified" || Object.keys(groups).length > 0
      || Boolean(posthog.get_property("__alias") || posthog.get_property("$epp"));
  }

  let current;
  // A flag of somebody who signed in since the call was made is not this person's.
  const ofSamePerson = (read) => attempt((posthog) =>
    (current?.distinctId && posthog.get_distinct_id() === current.distinctId ? json(read(posthog)) : undefined));

  return {
    snapshot: () => attempt((posthog) => {
      const distinctId = posthog.get_distinct_id();
      if (!isCapturing(posthog) || !distinctId || distinctId === COOKIELESS) return {};
      const groups = Object.fromEntries(Object.entries(posthog.getGroups()).map(([type, key]) => [type, String(key)]));
      return { distinctId, sessionId: posthog.get_session_id(), groups, personProfile: hasProfile(posthog, groups) };
    }, {}),
    enter: (context) => { current = context; },
    context: () => json(current),
    capturing: () => attempt((posthog) => (isCapturing(posthog) ? "1" : "0"), "0"),
    flag: (key) => ofSamePerson((posthog) => posthog.getFeatureFlag(key)),
    payload: (key) => ofSamePerson((posthog) => (posthog.getFeatureFlagResult
      ? posthog.getFeatureFlagResult(key, { send_event: false })?.payload
      : posthog.getFeatureFlagPayload(key))),
  };
}

// The operations of `posthog_web_host`, and the answers of NEXT that are not a time in milliseconds.
const NEXT = 1;
const FLUSH_DUE = 2;
const FLUSH = 3;
const SHUTDOWN = 4;
const IDLE = 0xffffffff;
const INVALID = 0xfffffffe;
const KEEP_REFUSED = 2;

/**
 * Instantiate a compiled WebAssembly.Module, and return `{ call, flush, shutdown, background }`.
 * Calls on this instance take turns, including allocation and cleanup: even the allocator must not
 * enter a suspended Blood stack.
 *
 * A client that an export passes to `posthog.web.keep` is flushed in the background, at its own
 * `flush_interval_ms`, when a queue is full and when the page is hidden. Without queued events there
 * is no timer, and one does not keep Node running.
 *
 * `env` has the variables that native programs read from the environment, such as
 * `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST`. A trap that escapes an export is thrown again, after
 * it was reported as a fatal `$exception`: with `crashReports`, by the loader itself (see
 * `crashReporter` for its fields, which `env` fills in), or with `captureCrash(event, properties)`
 * by a client of your own.
 *
 * `posthogJs` is the posthog-js of the page, or a function that returns it, for one that loads
 * later. `posthog.web.Page` then has its person, session, groups and flags, and nothing is captured
 * while posthog-js has not loaded or the person opted out.
 */
export async function posthogInstance(module, options) {
  return createInstance(module, options);
}

async function createInstance(module, { env, crashReports, captureCrash, posthogJs } = {}, { pooled = false } = {}) {
  const page = posthogJs ? pageOf(posthogJs) : undefined;
  if (crashReports && captureCrash) throw new TypeError("pass either crashReports or captureCrash");
  if (crashReports) captureCrash = crashReporter(crashReports === true ? {} : crashReports, env);
  if (captureCrash !== undefined && typeof captureCrash !== "function") {
    throw new TypeError("expected a host capture function");
  }
  let app;
  const posthog = posthogAsync(() => app.memory, { env, keep, page });
  checkImports(module, posthog.imports);
  app = (await WebAssembly.instantiate(module, { env: posthog.imports })).exports;
  app.__wasm_call_ctors?.();
  let last = Promise.resolve();
  let trapped = false;
  // The kept clients by handle, each with its timer.
  const clients = new Map();

  async function invoke(name, values) {
    if (trapped) throw new Error("a Blood export trapped; create a new instance");
    if (typeof name !== "string") throw new TypeError("expected a Blood export name");
    const fn = app[name];
    if (typeof fn !== "function" || name.startsWith("blood_") || name.startsWith("__")) {
      throw new TypeError(`no application export named ${name}`);
    }
    const args = [];
    const buffers = [];
    try {
      for (const value of values) {
        if (!(value instanceof Uint8Array)) {
          args.push(value);
          continue;
        }
        const length = value.length;
        const pointer = length ? app.blood_alloc(length, 16) >>> 0 : 0;
        if (!pointer && length) throw new Error("the module is out of memory");
        if (pointer) buffers.push([pointer, length]);
        new Uint8Array(app.memory.buffer, pointer, length).set(value);
        args.push(pointer, length);
      }
      if (args.length !== fn.length) throw new TypeError(`wrong number of arguments for ${name}`);
      return await posthog.wrap(fn)(...args);
    } catch (error) {
      // A trap can leave the stack and allocator in an unknown state.
      if (error instanceof WebAssembly.RuntimeError) trapped = true;
      throw error;
    } finally {
      if (!trapped) for (const [pointer, length] of buffers) app.blood_free(pointer, length);
    }
  }

  const supervised = (name, values) => captureCrash && !trapped
    ? superviseWasm(app, () => invoke(name, values), captureCrash)
    : invoke(name, values);

  // Runs `job` once the calls before it have ended, and sets the timers before the next one.
  function enqueue(job) {
    const result = last.then(job).finally(schedule);
    last = result.catch(() => {});
    return result;
  }

  /** Call the export `name` and return a promise of its result. Pass strings and Uint8Arrays for [u8] parameters, scalars for the rest. */
  async function call(name, ...args) {
    const values = args.map(snapshot);
    // The person who made the call, who may be another one when its turn comes.
    const context = page?.snapshot();
    return enqueue(() => {
      page?.enter(context);
      return supervised(name, values);
    });
  }

  // Runs inside `posthog.web.keep`. 1 says that this host flushes the client.
  function keep(handle) {
    if (pooled) {
      console.warn("posthog: a posthogPool cannot keep a client, because its calls run on any instance; use posthogInstance");
      return KEEP_REFUSED;
    }
    if (!clients.size) globalThis.document?.addEventListener("visibilitychange", onVisibility);
    clients.set(handle, {});
    return 1;
  }

  function forget(handle) {
    clearTimeout(clients.get(handle)?.timer);
    clients.delete(handle);
    if (!clients.size) globalThis.document?.removeEventListener("visibilitychange", onVisibility);
  }

  function onVisibility() {
    if (document.visibilityState === "hidden") flush().catch(() => {});
  }

  // Only between calls: while one is suspended, nothing may enter the instance.
  function nextMs(handle) {
    try {
      return app.posthog_web_host(NEXT, handle) >>> 0;
    } catch {
      trapped = true;
      return INVALID;
    }
  }

  function schedule() {
    for (const [handle, client] of [...clients]) {
      if (trapped) {
        forget(handle);
        continue;
      }
      if (client.closing) continue;
      clearTimeout(client.timer);
      const next = nextMs(handle);
      if (next === INVALID) forget(handle);
      else if (next === IDLE) client.flushAt = undefined;
      else {
        let delay = next;
        if (client.intervalMs) {
          client.flushAt ??= performance.now() + client.intervalMs;
          delay = Math.min(next, Math.max(0, client.flushAt - performance.now()));
        }
        client.timer = setTimeout(() => onTimer(handle, client), delay);
        client.timer.unref?.();
      }
    }
  }

  function onTimer(handle, client) {
    client.flushAt = undefined;
    enqueue(() => operate(client.intervalMs ? FLUSH : FLUSH_DUE, handle)).catch((error) => {
      forget(handle);
      console.warn("PostHog background flush stopped", error);
    });
  }

  // A program with a Reporter of its own exports the two functions that provide it.
  const own = typeof app.posthog_web_tick === "function" && typeof app.posthog_web_shutdown === "function";
  function operate(op, handle) {
    if (!own) return supervised("posthog_web_host", [op, handle]);
    return supervised(op === SHUTDOWN ? "posthog_web_shutdown" : "posthog_web_tick", [handle]);
  }

  /** Send what the kept clients have queued now, and return a promise of whether all of it arrived, for example for `ctx.waitUntil` of Cloudflare Workers. An outage makes it wait for the next flush. */
  async function flush() {
    const open = [...clients].filter(([, client]) => !client.closing);
    const sent = await Promise.all(open.map(([handle]) => enqueue(async () => {
      if (!clients.has(handle) || clients.get(handle).closing) return true;
      await operate(FLUSH, handle);
      return nextMs(handle) === IDLE;
    })));
    return !trapped && sent.every(Boolean);
  }

  function close(handle, client) {
    if (!client) return Promise.resolve(false);
    clearTimeout(client.timer);
    client.closing ??= enqueue(() => operate(SHUTDOWN, handle)).then(Boolean).finally(() => forget(handle));
    return client.closing;
  }

  /** Send the rest of a kept client and release it, or of all of them without `handle`. Returns a promise of whether everything arrived. */
  async function shutdown(handle) {
    const handles = handle === undefined ? [...clients.keys()] : [handle];
    // A trap has lost what the clients had.
    if (trapped) return false;
    return (await Promise.all(handles.map((h) => close(h, clients.get(h))))).every(Boolean);
  }

  /** Flush a client that posthog.web.keep returned at least every `intervalMs`, instead of at its own intervals, and return `{ shutdown }`. Not needed to flush in the background. */
  function background(handle, intervalMs) {
    const client = typeof handle === "bigint" ? clients.get(handle) : undefined;
    if (!client || client.closing) throw new TypeError("expected a live Blood client handle");
    if (intervalMs !== undefined && (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 0x7fffffff)) {
      throw new RangeError("expected a positive timer interval in milliseconds");
    }
    client.intervalMs = intervalMs;
    client.flushAt = undefined;
    enqueue(() => {});
    return { shutdown: () => close(handle, client) };
  }

  return {
    call, flush, shutdown, background,
    /** Whether an export trapped, after which every call fails. */
    get trapped() { return trapped; },
  };
}

/**
 * Runs calls at the same time, each on one of up to `size` instances of a compiled
 * WebAssembly.Module, and returns `{ call }`. Further calls wait for the first free instance, in
 * order. Instances are made when they are needed and used again, except after a trap. Takes the
 * options of `posthogInstance`.
 *
 * For exports that do their work in one call and shut their client down. Handles do not work,
 * because the next call may run on another instance: `posthog.web.keep` returns zero here.
 */
export function posthogPool(module, { size = 8, ...options } = {}) {
  if (!Number.isInteger(size) || size < 1) throw new RangeError("expected a positive pool size");
  if (options.posthogJs) throw new TypeError("a pool is for servers; use posthogInstance with posthogJs");
  const free = [];
  const waiting = [];
  let count = 0;

  async function run(app, name, values) {
    try {
      app ??= await createInstance(module, options, { pooled: true });
      return await app.call(name, ...values);
    } finally {
      const reusable = app && !app.trapped ? app : undefined;
      const next = waiting.shift();
      if (next) next(reusable);
      else if (reusable) free.push(reusable);
      else count--;
    }
  }

  /** Call the export `name` on a free instance and return a promise of its result, like `call` of `posthogInstance`. */
  async function call(name, ...args) {
    // The caller may change its buffers while the call waits.
    const values = args.map(snapshot);
    if (free.length) return run(free.pop(), name, values);
    if (count < size) {
      count++;
      return run(undefined, name, values);
    }
    return run(await new Promise((resolve) => waiting.push(resolve)), name, values);
  }

  return { call };
}
