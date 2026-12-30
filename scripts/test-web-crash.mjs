import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { posthogAsync } from "../web/posthog-async.js";
import { crashReporter, superviseWasm } from "../web/posthog-crash.js";

const module = await WebAssembly.compile(await readFile(process.argv[2]));
const bridge = posthogAsync(() => app.memory);
const app = (await WebAssembly.instantiate(module, { env: bridge.imports })).exports;
app.__wasm_call_ctors?.();
const run = bridge.wrap(app.run_case);
const ptr = app.blood_alloc(4, 16);
new Uint8Array(app.memory.buffer, ptr, 4).set(new TextEncoder().encode("trap"));

const reports = [];
const capture = (...args) => reports.push(args);
assert.equal(await superviseWasm(app, () => 42, capture), 42);
const failure = new Error("not a trap");
await assert.rejects(superviseWasm(app, () => { throw failure; }, capture), (error) => error === failure);
assert.equal(reports.length, 0);

await assert.rejects(superviseWasm(app, () => run(ptr, 4, ptr, 0), capture), WebAssembly.RuntimeError);
assert.equal(reports.length, 1);
const [name, properties] = reports[0];
assert.equal(name, "$exception");
assert.equal(properties.$exception_level, "fatal");
assert.equal(properties.$exception_source, "blood.wasm");
assert.equal(properties.blood_trap_code, 9);
const [exception] = properties.$exception_list;
assert.equal(exception.type, "assertion_failed");
assert.equal(exception.mechanism.handled, false);
assert.ok(!JSON.stringify(properties).includes("file://"));

const trap = new WebAssembly.RuntimeError("secret");
trap.stack = "at blood$std.hot.try_with_box_9b12453db1d56e1b2189e579f85e1d86$ef (wasm-function[4])\nat blood$my.app_my.app.inner_ed$ab (wasm-function[3])\nat blood$app_app.outer$cd (wasm-function[1])";
await assert.rejects(superviseWasm({}, () => { throw trap; }, capture), (error) => error === trap);
const [fallback] = reports[1][1].$exception_list;
assert.deepEqual(fallback.stacktrace.frames.map((f) => f.function), ["app.outer", "my.app.inner_ed", "std.hot.try_with_box"]);
assert.ok(!JSON.stringify(fallback).includes("secret"));
await assert.rejects(superviseWasm({}, () => { throw trap; }, async () => { throw failure; }), (error) => error === trap);

const requests = [];
let status = 200;
globalThis.fetch = async (url, init) => {
  requests.push({ url, ...init });
  return new Response("", { status });
};
const warnings = [];
console.warn = (message) => warnings.push(message);
await crashReporter({ projectToken: "phc_test", host: "https://eu.example.test/" }, { POSTHOG_RELEASE_ID: "rel-1" })("$exception", properties);
assert.equal(requests[0].url, "https://eu.example.test/i/v1/analytics/events");
assert.equal(requests[0].redirect, "manual");
const [event] = JSON.parse(requests[0].body).batch;
const v7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
assert.match(event.uuid, v7);
assert.ok(Math.abs(parseInt(event.uuid.replace("-", "").slice(0, 12), 16) - Date.now()) < 5000);
assert.match(event.distinct_id, v7);
assert.deepEqual(event.options, { process_person_profile: false });
assert.equal(event.properties.$release_id, "rel-1");
assert.equal(event.properties.$exception_level, "fatal");
assert.equal(warnings.length, 0);
status = 401;
await crashReporter({ projectToken: "phc_test" })("$exception", properties);
globalThis.fetch = async () => { throw new TypeError("offline"); };
await crashReporter({ projectToken: "phc_test" })("$exception", properties);
await crashReporter({ projectToken: "phx_personal" })("$exception", properties);
assert.equal(requests.length, 2);
assert.deepEqual(warnings.map((w) => /http_401|TypeError|phc_/.exec(w)?.[0]), ["http_401", "TypeError", "phc_"]);
console.log("✓ WebAssembly crash reports");
