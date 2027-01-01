// node scripts/test-web-instance.mjs cases.wasm (Node 24+). Uses real Blood exports and JSPI.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { posthogInstance, posthogPool } from "../web/posthog-instance.js";

const module = await WebAssembly.compile(await readFile(process.argv[2]));
const host = "https://example.test";

const batch = ["/i/v1/analytics/events", "/i/v1/logs", "/i/v1/traces"];
/** Gives up after a while, because polling for ever would keep a failed run from ending. */
async function until(condition) {
  for (const end = performance.now() + 3000; !condition();) {
    assert.ok(performance.now() < end, `still not true: ${condition}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** Answers every request once `held` is resolved, and records the paths. */
function serve(t, { held = Promise.resolve() } = {}) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(new URL(url).pathname);
    await held;
    return new Response('{"results":{}}');
  });
  return requests;
}

test("a kept client flushes at its interval, and shutdown waits for a suspended flush", { timeout: 5000 }, async (t) => {
  const app = await posthogInstance(module);
  const release = Promise.withResolvers();
  const requests = serve(t, { held: release.promise });
  const id = await app.call("ph_connect", host, 100, 10);
  assert.equal(await app.call("ph_capture", id), 1);
  assert.deepEqual(requests, []);
  await until(() => requests.length);
  const more = app.call("ph_capture", id);
  const close = app.shutdown(id);
  release.resolve();
  assert.equal(await more, 1);
  assert.equal(await close, true);
  assert.deepEqual(requests, [...batch, ...batch]);
  assert.equal(await app.call("ph_capture", id), 0);
  assert.equal(await app.shutdown(id), false);
});

test("a kept client has a timer only while something is queued", { timeout: 5000 }, async (t) => {
  const requests = serve(t);
  const set = t.mock.method(globalThis, "setTimeout");
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 100, 60_000);
  assert.equal(set.mock.callCount(), 0);
  await app.call("ph_capture", id);
  assert.equal(set.mock.callCount(), 1);
  assert.ok(set.mock.calls[0].arguments[1] > 59_000);
  assert.equal(set.mock.calls[0].result.hasRef(), false);
  assert.equal(await app.flush(), true);
  assert.deepEqual(requests, batch);
  assert.equal(set.mock.callCount(), 1);
});

test("a full queue is sent at once, but capture does not wait for it", { timeout: 5000 }, async (t) => {
  const release = Promise.withResolvers();
  const requests = serve(t, { held: release.promise });
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 2, 60_000);
  await app.call("ph_capture", id);
  // Would wait for ever if it waited for the request.
  assert.equal(await app.call("ph_capture", id), 1);
  await until(() => requests.length);
  release.resolve();
  assert.equal(await app.shutdown(), true);
  assert.equal(requests[0], batch[0]);
});

test("a full queue is sent before the calls that already wait", { timeout: 5000 }, async (t) => {
  const requests = serve(t);
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 2, 60_000);
  const order = [];
  const calls = Array.from({ length: 4 }, () => app.call("ph_capture", id).then(() => order.push(requests.filter((path) => path === batch[0]).length)));
  await Promise.all(calls);
  assert.deepEqual(order, [0, 0, 1, 1]);
});

test("captures without a pause do not keep a full queue from being sent", { timeout: 5000 }, async (t) => {
  const requests = serve(t);
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 2, 60_000);
  for (let i = 0; i < 20; i++) await app.call("ph_capture", id);
  assert.ok(requests.filter((path) => path === batch[0]).length >= 5);
  assert.equal(await app.shutdown(), true);
});

test("an outage is left time to pass by the timer", { timeout: 5000 }, async (t) => {
  const requests = [];
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (url) => { requests.push(url); throw new TypeError("offline"); });
  const set = t.mock.method(globalThis, "setTimeout");
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 100, 60_000);
  await app.call("ph_capture", id);
  assert.equal(await app.flush(), false);
  assert.ok(requests.length > 0);
  assert.ok(set.mock.calls.at(-1).arguments[1] > 1000);
});

test("flush and shutdown say when PostHog refused what they sent", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 401 }));
  t.mock.method(console, "warn", () => {});
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 100, 60_000);
  await app.call("ph_capture", id);
  assert.equal(await app.flush(), false);
  await app.call("ph_capture", id);
  assert.equal(await app.shutdown(), false);
});

test("flush and shutdown take their turn after the calls before them", async (t) => {
  const requests = serve(t);
  const app = await posthogInstance(module);
  const opening = app.call("ph_connect", host, 100, 60_000);
  const closed = app.shutdown();
  const id = await opening;
  assert.equal(await closed, true);
  assert.equal(await app.call("ph_capture", id), 0);

  const next = await app.call("ph_connect", host, 100, 60_000);
  app.call("ph_capture", next);
  const flushed = app.flush();
  app.shutdown(next);
  assert.equal(await flushed, true);
  assert.deepEqual(requests, batch);
});

test("background sets a longer interval than the client's", { timeout: 5000 }, async (t) => {
  const requests = serve(t);
  const set = t.mock.method(globalThis, "setTimeout");
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 100, 10);
  app.background(id, 60_000);
  await app.call("ph_capture", id);
  assert.ok(set.mock.calls.at(-1).arguments[1] > 59_000);
  assert.deepEqual(requests, []);
});

test("a trap while the timers are set is thrown and reported", async (t) => {
  const reports = [];
  const instantiate = WebAssembly.instantiate;
  t.mock.method(WebAssembly, "instantiate", async (...args) => {
    const { exports } = await instantiate(...args);
    return { exports: { ...exports, posthog_web_host: exports.ph_trap } };
  });
  const app = await posthogInstance(module, { captureCrash: (...args) => reports.push(args) });
  await assert.rejects(app.call("ph_connect", host, 100, 10), WebAssembly.RuntimeError);
  assert.equal(reports.length, 1);
  assert.equal(app.trapped, true);
  assert.equal(await app.shutdown(), false);
});

test("background sets another interval", { timeout: 5000 }, async (t) => {
  const requests = serve(t);
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 100, 60_000);
  assert.throws(() => app.background(0n), /handle/);
  assert.throws(() => app.background(id, 0), /interval/);
  const timer = app.background(id, 10);
  await app.call("ph_capture", id);
  await until(() => requests.length === 3);
  assert.equal(timer.shutdown(), timer.shutdown());
  assert.equal(await timer.shutdown(), true);
  assert.throws(() => app.background(id), /handle/);
});

test("a program's own exports take the place of the package's", { timeout: 5000 }, async (t) => {
  const requests = serve(t);
  const instantiate = WebAssembly.instantiate;
  t.mock.method(WebAssembly, "instantiate", async (...args) => {
    const { exports } = await instantiate(...args);
    return { exports: { ...exports, posthog_web_tick: exports.ph_tick, posthog_web_shutdown: exports.ph_shutdown } };
  });
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 100, 10);
  await app.call("ph_capture", id);
  await until(() => requests.length === 3);
  await app.call("ph_capture", id);
  assert.equal(await app.flush(), true);
  assert.equal(await app.shutdown(), true);
  assert.deepEqual(requests, [...batch, ...batch]);
});

test("a hidden page flushes with keepalive", { timeout: 5000 }, async (t) => {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  globalThis.document = page;
  t.after(() => delete globalThis.document);
  const kept = [];
  t.mock.method(globalThis, "fetch", async (_, { keepalive }) => { kept.push(keepalive); return new Response('{"results":{}}'); });
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 100, 60_000);
  await app.call("ph_capture", id);
  page.dispatchEvent(new Event("visibilitychange"));
  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  await until(() => kept.length === 3);
  assert.deepEqual(kept, [true, true, true]);
});

test("a trap loses the kept clients and their timers", { timeout: 5000 }, async (t) => {
  const requests = serve(t);
  const warn = t.mock.method(console, "warn", () => {});
  const app = await posthogInstance(module);
  const id = await app.call("ph_connect", host, 100, 10);
  await app.call("ph_capture", id);
  const captured = app.call("ph_capture", id);
  const trap = app.call("run_case", "trap", "");
  await captured;
  await assert.rejects(trap, WebAssembly.RuntimeError);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(requests, []);
  assert.equal(warn.mock.calls.filter(({ arguments: [text] }) => /flush/.test(text)).length, 0);
  assert.equal(await app.flush(), false);
  assert.equal(await app.shutdown(), false);
});

test("isolated requests overlap, but calls on one instance take turns", { timeout: 5000 }, async (t) => {
  const other = await posthogInstance(module);
  // Observe the first instance's actual allocator, including any calls during suspension.
  const instantiate = WebAssembly.instantiate;
  const allocations = [];
  t.mock.method(WebAssembly, "instantiate", async (...args) => {
    const { exports } = await instantiate(...args);
    return { exports: {
      ...exports,
      blood_alloc(...args) { allocations.push("alloc"); return exports.blood_alloc(...args); },
      blood_free(...args) { allocations.push("free"); return exports.blood_free(...args); },
    } };
  });
  const app = await posthogInstance(module);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path === "/slow/headers") {
      started.resolve();
      await release.promise;
    }
    if (path === "/large") return new Response("0123456789".repeat(30_000));
    return new Response("short and stout", { status: 418, headers: { "X-Teapot": "yes" } });
  });

  const slow = app.call("run_case", "headers", `${host}/slow`);
  await started.promise;
  // The host must snapshot mutable inputs now, but not enter the suspended instance to do it.
  const bytes = Buffer.from(`${host}/José`);
  const waiting = app.call("run_case", "headers", bytes);
  bytes.fill(0);
  assert.equal(await other.call("run_case", "large", host), 1);
  assert.deepEqual(requests, ["/slow/headers", "/large"]);
  assert.deepEqual(allocations, ["alloc", "alloc"]);
  release.resolve();
  assert.deepEqual(await Promise.all([slow, waiting]), [1, 1]);
  assert.deepEqual(requests, ["/slow/headers", "/large", "/Jos%C3%A9/headers"]);
  assert.deepEqual(allocations, ["alloc", "alloc", "free", "free", "alloc", "alloc", "free", "free"]);
});

test("a pool runs calls at the same time, and the rest in order", { timeout: 5000 }, async (t) => {
  const made = t.mock.method(WebAssembly, "instantiate");
  const requests = [];
  const answers = [];
  t.mock.method(globalThis, "fetch", (url) => {
    requests.push(new URL(url).pathname);
    return new Promise((resolve) => answers.push(() => resolve(new Response("short and stout", { status: 418, headers: { "X-Teapot": "yes" } }))));
  });
  const pool = posthogPool(module, { size: 2 });
  const bytes = Buffer.from(`${host}/3`);
  const calls = [`${host}/1`, `${host}/2`, bytes, `${host}/4`].map((base) => pool.call("run_case", "headers", base));
  bytes.fill(0);
  await until(() => requests.length === 2);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(requests, ["/1/headers", "/2/headers"]);
  for (let i = 0; i < 4; i++) {
    await until(() => answers.length > i);
    answers[i]();
  }
  assert.deepEqual(await Promise.all(calls), [1, 1, 1, 1]);
  assert.deepEqual(requests.slice(2), ["/3/headers", "/4/headers"]);
  assert.equal(await pool.call("run_case", "random", ""), 1);
  assert.equal(made.mock.callCount(), 2);
});

test("a pool replaces an instance that trapped or could not be made", async (t) => {
  const made = t.mock.method(WebAssembly, "instantiate");
  made.mock.mockImplementationOnce(async () => { throw new RangeError("out of memory"); });
  const reports = [];
  const pool = posthogPool(module, { size: 1, captureCrash: (...args) => reports.push(args) });
  const results = await Promise.allSettled(["random", "trap", "random", "random"].map((name) => pool.call("run_case", name, "")));
  assert.deepEqual(results.map((r) => r.value ?? r.reason.name), ["RangeError", "RuntimeError", 1, 1]);
  assert.equal(reports.length, 1);
  assert.equal(made.mock.callCount(), 3);
  assert.throws(() => posthogPool(module, { size: 0 }), /size/);
});

/** What the loader uses of posthog-js. */
function fakePosthogJs(state = {}) {
  const js = {
    __loaded: true,
    config: { person_profiles: "identified_only" },
    reads: [],
    id: "anon-1",
    groups: {},
    properties: {},
    capturing: true,
    get_distinct_id: () => js.id,
    get_session_id: () => "session-1",
    getGroups: () => js.groups,
    get_property: (key) => js.properties[key],
    is_capturing: () => js.capturing,
    has_opted_out_capturing: () => false,
    getFeatureFlag: (key) => { js.reads.push(key); return { on: true, off: false, color: "blue" }[key]; },
    getFeatureFlagResult: (key, { send_event }) => { assert.equal(send_event, false); return key === "color" ? { payload: { hex: "#00f" } } : undefined; },
    ...state,
  };
  return js;
}

/** Runs `ph_page` and returns its result and the bodies of what was sent. */
async function runPage(t, posthogJs, { flag = "color", meanwhile } = {}) {
  const events = [];
  const logs = [];
  const warn = t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    const sent = JSON.parse(new TextDecoder().decode(body));
    if (sent.batch) events.push(...sent.batch);
    else logs.push(...sent.resourceLogs[0].scopeLogs[0].logRecords);
    return new Response('{"results":{}}');
  });
  const app = await posthogInstance(module, { posthogJs });
  const result = app.call("ph_page", host, flag);
  meanwhile?.();
  const enabled = await result;
  // The id that the module saw, which it could send elsewhere.
  const seen = warn.mock.calls.at(-1).arguments[0].replace("page of ", "");
  return { enabled, events, logs, seen };
}

test("events carry the person, session and groups of posthog-js, which reports the flag reads", async (t) => {
  const js = fakePosthogJs({ groups: { company: "acme", seat: 7 } });
  const { enabled, events, logs, seen } = await runPage(t, js);
  assert.equal(seen, "anon-1");
  assert.equal(enabled, 1);
  assert.deepEqual(js.reads, ["color"]);
  const [page, own] = events;
  assert.equal(events.length, 3);
  assert.equal(page.distinct_id, "anon-1");
  assert.equal(page.session_id, "session-1");
  assert.deepEqual(page.properties.$groups, { company: "acme", seat: "7" });
  assert.equal(page.properties.payload, '{"hex":"#00f"}');
  assert.deepEqual(page.options, {});
  assert.equal(own.distinct_id, "own");
  assert.equal(own.session_id, "session-1");
  assert.deepEqual(own.properties.$groups, { company: "own", seat: "7" });
  const attributes = Object.fromEntries(logs[0].attributes.map(({ key, value }) => [key, value.stringValue]));
  assert.equal(attributes.posthogDistinctId, "anon-1");
  assert.equal(attributes.sessionId, "session-1");
});

test("a person gets a profile only where posthog-js gives one", async (t) => {
  const options = async (state) => {
    const [page, own, same] = (await runPage(t, fakePosthogJs(state))).events;
    assert.deepEqual(own.options, {});
    assert.deepEqual(same.options, page.options);
    return page.options;
  };
  const without = { process_person_profile: false };
  assert.deepEqual(await options({}), without);
  assert.deepEqual(await options({ properties: { $user_state: "identified" } }), {});
  assert.deepEqual(await options({ config: { person_profiles: "always" } }), {});
  assert.deepEqual(await options({ config: { person_profiles: "never" }, properties: { $user_state: "identified" } }), without);
});

test("nothing is captured after an opt-out, before posthog-js has loaded or when it fails", async (t) => {
  const broken = () => { throw new Error("broken"); };
  for (const js of [fakePosthogJs({ capturing: false }), fakePosthogJs({ __loaded: false }), () => undefined, broken, fakePosthogJs({ is_capturing: broken }),
    fakePosthogJs({ has_opted_out_capturing: () => true }), fakePosthogJs({ id: "$posthog_cookieless" })]) {
    const { enabled, events, logs } = await runPage(t, js);
    assert.deepEqual([enabled, events, logs], [0, [], []]);
  }
  // Older versions of posthog-js have no is_capturing.
  assert.equal((await runPage(t, fakePosthogJs({ is_capturing: undefined, has_opted_out_capturing: () => true }))).events.length, 0);
  assert.equal((await runPage(t, fakePosthogJs({ is_capturing: undefined, has_opted_out_capturing: () => false }))).events.length, 3);
});

test("consent that comes after a call is not for that call", async (t) => {
  const js = fakePosthogJs({ capturing: false });
  assert.deepEqual((await runPage(t, js, { meanwhile: () => { js.capturing = true; } })).events, []);
  const later = fakePosthogJs();
  const { enabled, events, seen } = await runPage(t, later, { meanwhile: () => { later.capturing = false; } });
  assert.deepEqual([enabled, events, later.reads, seen], [0, [], [], ""]);
});

test("a trap belongs to the person who made the call", async (t) => {
  const people = [];
  t.mock.method(globalThis, "fetch", async (_, { body }) => { people.push(JSON.parse(body).batch[0].distinct_id); return new Response("{}"); });
  let person = "user-1";
  const app = await posthogInstance(module, { crashReports: { projectToken: "phc_test", distinctId: () => person } });
  const trap = app.call("run_case", "trap", "");
  person = "user-2";
  await assert.rejects(trap, WebAssembly.RuntimeError);
  assert.deepEqual(people, ["user-1"]);

  const pool = posthogPool(module, { size: 1, crashReports: { projectToken: "phc_test", distinctId: () => person } });
  const traps = ["user-3", "user-4"].map((id) => { person = id; return pool.call("run_case", "trap", ""); });
  person = "user-5";
  await Promise.allSettled(traps);
  assert.deepEqual(people, ["user-1", "user-3", "user-4"]);
});

test("the loader reports no trap of a person who opted out", async (t) => {
  const reports = [];
  t.mock.method(globalThis, "fetch", async (url) => { reports.push(url); return new Response("{}"); });
  for (const [capturing, count] of [[false, 0], [true, 1]]) {
    const app = await posthogInstance(module, { posthogJs: fakePosthogJs({ capturing }), crashReports: { projectToken: "phc_test" } });
    await assert.rejects(app.call("run_case", "trap", ""), WebAssembly.RuntimeError);
    assert.equal(reports.length, count);
  }
});

test("a trap on a page belongs to its person and session", async (t) => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_, { body }) => { sent.push(JSON.parse(body).batch[0]); return new Response("{}"); });
  for (const distinctId of [undefined, "own"]) {
    const app = await posthogInstance(module, { posthogJs: fakePosthogJs(), crashReports: { projectToken: "phc_test", distinctId } });
    await assert.rejects(app.call("run_case", "trap", ""), WebAssembly.RuntimeError);
  }
  assert.deepEqual(sent.map((event) => [event.distinct_id, event.session_id, event.options]),
    [["anon-1", "session-1", { process_person_profile: false }], ["own", "session-1", {}]]);
});

test("an instance without posthog-js captures, and shares no person", async (t) => {
  const { enabled, events } = await runPage(t, undefined);
  assert.equal(enabled, 0);
  assert.match(events[0].distinct_id, /^[0-9a-f-]{36}$/);
  assert.equal(events[0].session_id, undefined);
  assert.deepEqual(events[0].options, { process_person_profile: false });
});

test("a trap gives a visitor no profile that posthog-js does not", async (t) => {
  const options = [];
  t.mock.method(globalThis, "fetch", async (_, { body }) => { options.push(JSON.parse(body).batch[0].options); return new Response("{}"); });
  for (const [person_profiles, distinctId, id = "anon-1"] of [["never", " anon-1 "], ["never", "anon-1", " anon-1 "], ["always", "anon-1"], ["never", "own"]]) {
    const app = await posthogInstance(module, { posthogJs: fakePosthogJs({ id, config: { person_profiles } }), crashReports: { projectToken: "phc_test", distinctId } });
    await assert.rejects(app.call("run_case", "trap", ""), WebAssembly.RuntimeError);
  }
  assert.deepEqual(options, [{ process_person_profile: false }, { process_person_profile: false }, {}, {}]);
});

test("a call belongs to the person who made it, also when somebody else signs in before its turn", async (t) => {
  const js = fakePosthogJs();
  const { enabled, events } = await runPage(t, js, { meanwhile: () => { js.id = "user-2"; } });
  assert.equal(events[0].distinct_id, "anon-1");
  assert.equal(enabled, 0);
  assert.deepEqual(js.reads, []);

  const member = fakePosthogJs({ groups: { company: "acme" } });
  const queued = await runPage(t, member, { meanwhile: () => { member.groups = { company: "other" }; } });
  assert.deepEqual(queued.events[0].properties.$groups, { company: "acme" });
  assert.equal(queued.events[0].properties.payload, "none");
  assert.deepEqual([queued.enabled, member.reads], [0, []]);
  assert.throws(() => posthogPool(module, { posthogJs: js }), /posthogInstance/);
});

test("a pool keeps no client", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  assert.equal(await posthogPool(module).call("ph_connect", host, 100, 10), 0n);
  assert.match(warn.mock.calls[0].arguments[0], /posthogInstance/);
});

test("an escaping trap is reported once, and queued calls cannot reenter the failed instance", async () => {
  const reports = [];
  const app = await posthogInstance(module, { captureCrash: (...args) => reports.push(args) });
  const trapped = app.call("run_case", "trap", "");
  const next = app.call("run_case", "random", "");
  await assert.rejects(trapped, WebAssembly.RuntimeError);
  await assert.rejects(next, /create a new instance/);
  assert.equal(reports.length, 1);
  assert.equal(reports[0][0], "$exception");
  assert.equal(reports[0][1].blood_trap_code, 9);
});

test("env reaches the client, and nothing else in it reaches the module", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, token: Object.fromEntries(init.headers).Authorization, body: JSON.parse(new TextDecoder().decode(init.body)) });
    return new Response('{"results":{}}');
  });
  const app = await posthogInstance(module, { env: {
    POSTHOG_PROJECT_TOKEN: "phc_env", POSTHOG_HOST: "https://eu.example.test", POSTHOG_RELEASE_ID: "rel-1", POSTHOG_RUNTIME: "client", SECRET: "s",
  } });
  assert.equal(await app.call("ph_from_env"), 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://eu.example.test/i/v1/analytics/events");
  assert.equal(requests[0].token, "Bearer phc_env");
  const { properties } = requests[0].body.batch[0];
  assert.equal(properties.$release_id, "rel-1");
  assert.equal(properties.$is_server, false);

  t.mock.method(console, "warn", () => {});
  for (const env of [undefined, { POSTHOG_PROJECT_TOKEN: " " }, { POSTHOG_PROJECT_TOKEN: "phx_personal" }]) {
    assert.equal(await (await posthogInstance(module, { env })).call("ph_from_env"), 0);
  }
  assert.equal(requests.length, 1);
});

test("a module that needs a newer loader says what to do", async (t) => {
  const { imports } = WebAssembly.Module;
  t.mock.method(WebAssembly.Module, "imports", (m) => [...imports(m), { module: "env", name: "posthog_web_later", kind: "function" }]);
  await assert.rejects(posthogInstance(module), /lack posthog_web_later: copy them again/);
});

test("the loader reports a trap itself", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    return new Response("{}");
  });
  const app = await posthogInstance(module, { env: { POSTHOG_PROJECT_TOKEN: "phc_env" }, crashReports: { distinctId: () => "user-1" } });
  await assert.rejects(app.call("run_case", "trap", ""), WebAssembly.RuntimeError);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.headers.Authorization, "Bearer phc_env");
  const [event] = JSON.parse(requests[0].init.body).batch;
  assert.equal(event.event, "$exception");
  assert.equal(event.distinct_id, "user-1");
  assert.equal(event.properties.$exception_list[0].type, "assertion_failed");
  await assert.rejects(posthogInstance(module, { crashReports: true, captureCrash() {} }), /either/);
});

test("bad arguments and runtime exports are rejected without blocking later calls", async () => {
  const app = await posthogInstance(module);
  await assert.rejects(app.call("run_case", "headers"), /wrong number/);
  await assert.rejects(app.call("run_case", {}, host), /expected a scalar/);
  await assert.rejects(app.call("blood_alloc", 1, 16), /no application export/);
  assert.equal(await app.call("run_case", "random", ""), 1);
});
