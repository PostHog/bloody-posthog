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

/**
 * Instantiate a compiled WebAssembly.Module, and return `{ call, background }`. Calls on this
 * instance take turns, including allocation and cleanup: even the allocator must not enter a
 * suspended Blood stack.
 *
 * `env` has the variables that native programs read from the environment, such as
 * `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST`. A trap that escapes an export is thrown again, after
 * it was reported as a fatal `$exception`: with `crashReports`, by the loader itself (see
 * `crashReporter` for its fields, which `env` fills in), or with `captureCrash(event, properties)`
 * by a client of your own.
 */
export async function posthogInstance(module, { env, crashReports, captureCrash } = {}) {
  if (crashReports && captureCrash) throw new TypeError("pass either crashReports or captureCrash");
  if (crashReports) captureCrash = crashReporter(crashReports === true ? {} : crashReports, env);
  if (captureCrash !== undefined && typeof captureCrash !== "function") {
    throw new TypeError("expected a host capture function");
  }
  let app;
  const posthog = posthogAsync(() => app.memory, { env });
  checkImports(module, posthog.imports);
  app = (await WebAssembly.instantiate(module, { env: posthog.imports })).exports;
  app.__wasm_call_ctors?.();
  let last = Promise.resolve();
  let trapped = false;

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

  /** Call the export `name` and return a promise of its result. Pass strings and Uint8Arrays for [u8] parameters, scalars for the rest. */
  async function call(name, ...args) {
    const values = args.map(snapshot);
    const result = last.then(() => {
      if (!captureCrash || trapped) return invoke(name, values);
      return superviseWasm(app, () => invoke(name, values), captureCrash);
    });
    last = result.catch(() => {});
    return result;
  }

  const active = new Set();

  /** Flush a client returned by posthog.web.keep every `intervalMs`, and return `{ shutdown }`, which drains and releases it. */
  function background(handle, intervalMs = 5000) {
    if (typeof handle !== "bigint" || !handle) throw new TypeError("expected a live Blood client handle");
    if (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 0x7fffffff) {
      throw new RangeError("expected a positive timer interval in milliseconds");
    }
    if (typeof app.posthog_web_tick !== "function" || typeof app.posthog_web_shutdown !== "function") {
      throw new Error("export posthog_web_tick and posthog_web_shutdown for background flushing");
    }
    if (active.has(handle)) throw new Error("this client already has a timer");
    active.add(handle);
    let closing;
    let timer = setTimeout(tick, intervalMs);
    async function tick() {
      try {
        if (!await call("posthog_web_tick", handle)) throw new Error("invalid Blood client handle");
        if (!closing) timer = setTimeout(tick, intervalMs);
      } catch (error) {
        active.delete(handle);
        console.warn("PostHog background flush stopped", error);
      }
    }
    function shutdown() {
      clearTimeout(timer);
      closing ??= call("posthog_web_shutdown", handle).then(Boolean).finally(() => active.delete(handle));
      return closing;
    }
    return { shutdown };
  }

  return { call, background };
}
