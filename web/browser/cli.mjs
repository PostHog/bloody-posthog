// Node, Bun and Deno: cli.mjs <cases.wasm> <JSON input>. Prints the results as JSON.
import { readFile } from "node:fs/promises";
import process from "node:process";
import { runCases } from "./async.js";

const { names, host } = JSON.parse(process.argv[3]);
const results = await runCases(await WebAssembly.compile(await readFile(process.argv[2])), names, host);
process.stdout.write(`${JSON.stringify(results)}\n`, () => process.exit(0));
