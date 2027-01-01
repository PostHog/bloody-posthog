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
  // In its cookieless modes posthog-js still captures for somebody who opted out, in a way that this
  // SDK cannot.
  const isCapturing = (posthog) => Boolean(posthog.is_capturing?.() ?? true) && !posthog.has_opted_out_capturing()
    && posthog.get_distinct_id() !== COOKIELESS;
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
  const groupsOf = (posthog) => Object.fromEntries(Object.entries(posthog.getGroups()).map(([type, key]) => [type, String(key)]));
  // A flag of somebody who signed in since the call was made, or of another group, is not this
  // person's.
  const ofSamePerson = (read) => attempt((posthog) => {
    const isSame = current?.distinctId && isCapturing(posthog) && posthog.get_distinct_id() === current.distinctId
      && json(groupsOf(posthog)) === json(current.groups);
    return isSame ? json(read(posthog)) : undefined;
  });

  // Consent that comes later is not for a call that was made before it.
  const mayCapture = () => attempt((posthog) => Boolean(current?.consent) && isCapturing(posthog), false);

  return {
    snapshot: () => attempt((posthog) => {
      if (!isCapturing(posthog)) return {};
      const distinctId = posthog.get_distinct_id();
      if (!distinctId) return { consent: true };
      const groups = groupsOf(posthog);
      return { consent: true, distinctId, sessionId: posthog.get_session_id(), groups, personProfile: hasProfile(posthog, groups) };
    }, {}),
    enter: (context) => { current = context; },
    context: () => (mayCapture() ? json(current) : undefined),
    capturing: () => (mayCapture() ? "1" : "0"),
    sessionId: () => current?.sessionId || undefined,
    // The capture options for an event of `person`.
    optionsFor: (person) => (person && person === current?.distinctId?.trim() && !current.personProfile ? { process_person_profile: false } : {}),
    flag: (key) => ofSamePerson((posthog) => posthog.getFeatureFlag(key)),
    payload: (key) => ofSamePerson((posthog) => (posthog.getFeatureFlagResult
      ? posthog.getFeatureFlagResult(key, { send_event: false })?.payload
      : posthog.getFeatureFlagPayload(key))),
  };
}

// The person for a trap report of `crashReports`.
function personOf(crashReports) {
  try {
    const { distinctId } = crashReports || {};
    return String((typeof distinctId === "function" ? distinctId() : distinctId) ?? "").trim();
  } catch {
    return "";
  }
}

// The operations of `posthog_web_host`, and the answers of NEXT that are not a time in milliseconds.
const NEXT = 1;
const FLUSH_DUE = 2;
const FLUSH = 3;
const SHUTDOWN = 4;
const INTERVAL = 5;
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
 * by a client of your own. The call waits for the report before it throws, with `crashReports` for
 * at most five seconds.
 *
 * `posthogJs` is the posthog-js of the page, or a function that returns it, for one that loads
 * later. `posthog.web.Page` then has its person, session, groups and flags, and nothing is captured
 * while posthog-js has not loaded or the person opted out. A report of `crashReports` has its
 * session, and its person when `distinctId` gives none.
 */
export async function posthogInstance(module, options) {
  return createInstance(module, options);
}

async function createInstance(module, { env, crashReports, captureCrash, posthogJs } = {}, { pooled = false } = {}) {
  const page = posthogJs ? pageOf(posthogJs) : undefined;
  if (crashReports && captureCrash) throw new TypeError("pass either crashReports or captureCrash");
  // The person of the call that runs, for the report of its trap.
  let crashPerson;
  if (crashReports) {
    const report = crashReporter({ ...crashReports, distinctId: () => crashPerson }, env);
    captureCrash = async (event, properties) => {
      if (!page || page.capturing() === "1") await report(event, properties, { options: page?.optionsFor(crashPerson), sessionId: page?.sessionId() });
    };
  }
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
    // Those who made the call, who may be others when its turn comes.
    const context = page?.snapshot();
    const person = personOf(crashReports) || context?.distinctId?.trim() || "";
    const result = last.then(() => {
      page?.enter(context);
      crashPerson = person;
      return job();
    }).finally(() => schedule());
    // The caller does not wait for the flush, but the next call does.
    last = result.catch(() => {}).then(flushDue).catch(warnStopped);
    return result;
  }

  /** Call the export `name` and return a promise of its result. Pass strings and Uint8Arrays for [u8] parameters, scalars for the rest. */
  async function call(name, ...args) {
    const values = args.map(snapshot);
    return enqueue(() => supervised(name, values));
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

  const host = (op, handle, value = 0) => supervised("posthog_web_host", [op, handle, value]);

  // Runs between calls: while one is suspended, nothing may enter the instance.
  async function schedule(mayFlush = true) {
    try {
      if (trapped) return;
      for (const [handle, client] of [...clients]) {
        clearTimeout(client.timer);
        const next = await host(NEXT, handle) >>> 0;
        client.isDue = next === 0 && mayFlush;
        if (next === INVALID) forget(handle);
        if (next === INVALID || next === IDLE || client.isDue) continue;
        client.timer = setTimeout(() => enqueue(() => {}).catch(warnStopped), next);
        client.timer.unref?.();
      }
    } finally {
      if (trapped) for (const handle of [...clients.keys()]) forget(handle);
    }
  }

  // Runs before the calls that already wait, which could overflow a full queue. What is due again
  // afterwards waits for a timer, so that this cannot repeat without an end.
  async function flushDue() {
    const due = [...clients].filter(([, client]) => client.isDue);
    if (!due.length) return;
    try {
      for (const [handle] of due) await (own ? supervised("posthog_web_tick", [handle]) : host(FLUSH_DUE, handle));
    } finally {
      await schedule(false);
    }
  }

  const warnStopped = (error) => console.warn("PostHog background flush stopped", error);

  // A program with a Reporter of its own exports the two functions that provide it.
  const own = typeof app.posthog_web_tick === "function" && typeof app.posthog_web_shutdown === "function";

  // Runs `operate` for `handles`, or for the clients that are kept when its turn comes.
  function forClients(handles, operate) {
    return enqueue(async () => {
      let complete = !trapped;
      if (trapped) return complete;
      for (const handle of handles ?? [...clients.keys()]) {
        if (!clients.has(handle) || !await operate(handle)) complete = false;
      }
      return complete;
    });
  }

  /** Send what the kept clients have queued now, and return a promise of whether all of it arrived, for example for `ctx.waitUntil` of Cloudflare Workers. With an exported `posthog_web_tick`, it says only whether the queues are empty. */
  async function flush() {
    return forClients(undefined, async (handle) => {
      if (!own) return host(FLUSH, handle);
      await supervised("posthog_web_tick", [handle]);
      return await host(NEXT, handle) >>> 0 === IDLE;
    });
  }

  /** Send the rest of a kept client and release it, or of all of them without `handle`. Returns a promise of whether everything arrived. */
  async function shutdown(handle) {
    return forClients(handle === undefined ? undefined : [handle], (kept) => {
      forget(kept);
      return own ? supervised("posthog_web_shutdown", [kept]) : host(SHUTDOWN, kept);
    });
  }

  /** Flush a client that posthog.web.keep returned every `intervalMs`, instead of at its own intervals, and return `{ shutdown }`. Not needed to flush in the background. */
  function background(handle, intervalMs) {
    if (typeof handle !== "bigint" || !clients.has(handle)) throw new TypeError("expected a live Blood client handle");
    if (intervalMs !== undefined && (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 0x7fffffff)) {
      throw new RangeError("expected a positive timer interval in milliseconds");
    }
    forClients([handle], (kept) => host(INTERVAL, kept, intervalMs)).catch(() => {});
    let closing;
    return { shutdown: () => (closing ??= shutdown(handle)) };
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

  // A worker is an instance and the person of the call that it runs.
  async function createWorker(person) {
    const worker = { person };
    const crashReports = options.crashReports && { ...options.crashReports, distinctId: () => worker.person };
    worker.app = await createInstance(module, { ...options, crashReports }, { pooled: true });
    return worker;
  }

  async function run(worker, person, name, values) {
    try {
      worker ??= await createWorker(person);
      worker.person = person;
      return await worker.app.call(name, ...values);
    } finally {
      const reusable = worker && !worker.app.trapped ? worker : undefined;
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
    const person = personOf(options.crashReports);
    if (free.length) return run(free.pop(), person, name, values);
    if (count < size) {
      count++;
      return run(undefined, person, name, values);
    }
    return run(await new Promise((resolve) => waiting.push(resolve)), person, name, values);
  }

  return { call };
}
