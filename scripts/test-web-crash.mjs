import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { posthogAsync } from "../web/posthog-async.js";
import { superviseWasm } from "../web/posthog-crash.js";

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
trap.stack = "at blood$app.inner$ab (wasm-function[3])\nat blood$app.outer$cd (wasm-function[1])";
await assert.rejects(superviseWasm({}, () => { throw trap; }, capture), (error) => error === trap);
const [fallback] = reports[1][1].$exception_list;
assert.deepEqual(fallback.stacktrace.frames.map((f) => f.function), ["app.outer", "app.inner"]);
assert.ok(!JSON.stringify(fallback).includes("secret"));
await assert.rejects(superviseWasm({}, () => { throw trap; }, async () => { throw failure; }), (error) => error === trap);
console.log("✓ WebAssembly crash reports");
