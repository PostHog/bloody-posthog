// Node: wasi.mjs <cases.wasm> <JSON input>. Prints the results as JSON.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runAsyncCases } from "./async.js";
import { posthogWasi } from "./posthog-wasi.js";

const { names, host } = JSON.parse(process.argv[3]);
const module = await WebAssembly.compile(await readFile(process.argv[2]));
assert(WebAssembly.Module.imports(module).some((entry) => entry.module === "wasi_snapshot_preview1"), "expected a WASI Preview 1 build");
const app = await posthogWasi(module);
const runCase = app.wrap("run_case_wasi");
const port = Number(new URL(host).port);
const results = await runAsyncCases(names, (name) => runCase(names.indexOf(name), port));
console.log(JSON.stringify(results));
