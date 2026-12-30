// node scripts/test-web-instance.mjs cases.wasm (Node 24+). Uses real Blood exports and JSPI.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { posthogInstance } from "../web/posthog-instance.js";

const module = await WebAssembly.compile(await readFile(process.argv[2]));
const host = "https://example.test";

test("the host timer drains a Blood queue and shutdown waits for a suspended flush", { timeout: 5000 }, async (t) => {
  const app = await posthogInstance(module);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(new URL(url).pathname);
    if (requests.length === 1) {
      started.resolve();
      await release.promise;
    }
    return new Response('{"results":{}}');
  });
  const id = await app.call("ph_connect");
  assert.equal(await app.call("ph_capture", id), 1);
  assert.deepEqual(requests, []);
  assert.throws(() => app.background(0n), /handle/);
  assert.throws(() => app.background(id, 0), /interval/);
  const timer = app.background(id, 10);
  assert.throws(() => app.background(id), /already/);
  await started.promise;
  const more = app.call("ph_capture", id);
  const close = timer.shutdown();
  assert.equal(timer.shutdown(), close);
  release.resolve();
  assert.equal(await more, 1);
  assert.equal(await close, true);
  const batch = ["/i/v1/analytics/events", "/i/v1/logs", "/i/v1/traces"];
  assert.deepEqual(requests, [...batch, ...batch]);
  assert.equal(await app.call("ph_capture", id), 0);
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

test("bad arguments and runtime exports are rejected without blocking later calls", async () => {
  const app = await posthogInstance(module);
  await assert.rejects(app.call("run_case", "headers"), /wrong number/);
  await assert.rejects(app.call("run_case", {}, host), /expected a scalar/);
  await assert.rejects(app.call("blood_alloc", 1, 16), /no application export/);
  assert.equal(await app.call("run_case", "random", ""), 1);
});
