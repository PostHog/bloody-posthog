// Runs the cases through the JSPI host, in a page or any other runtime.
import { posthogInstance } from "./posthog-instance.js";

export async function runCases(module, names, host) {
  const app = await posthogInstance(module);
  const run = (name) => app.call("run_case", name, host);
  return runAsyncCases(names, run);
}

/** Exercises the same cases and overlapping calls on both JSPI targets. */
export async function runAsyncCases(names, run) {
  const results = {};
  for (const name of names) {
    try {
      results[name] = (await run(name)) ? "ok" : "failed";
    } catch (error) {
      results[name] = String(error);
    }
  }
  // The slower call was made first, so it has to end first.
  const ended = [];
  const passed = await Promise.all(["timeout", "headers"].map((name) => run(name).finally(() => ended.push(name))));
  results["overlapping calls take turns"] = passed.every(Boolean) && ended.join() === "timeout,headers" ? "ok" : `failed: ${ended}`;
  return results;
}
