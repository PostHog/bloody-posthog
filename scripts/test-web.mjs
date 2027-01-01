// Runs web/browser against a mock server on another origin.
// Usage: node scripts/test-web.mjs <cases.wasm> <host> <command>, where the host is
//   worker   a browser's Web Worker, with posthog.js
//   page     a browser page, with posthog-async.js
//   cli      node, bun or "deno run -A", with posthog-async.js
//   wasi     node, with posthog-wasi.js and a wasm32-wasip1 cdylib
//   workerd  Cloudflare's runtime, with posthog-async.js
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const [wasm, host, command, ...commandArgs] = process.argv.slice(2);
const names = ["headers", "large", "batch", "timeout", "refused", "bad url", "clock", "random", "retry", "queue", "outage", "redirects", "too large", "flags", "flags down", "log", "logs", "traces"];
const root = new URL("..", import.meta.url);
const CAPTURE = "/i/v1/analytics/events";
const requests = [];
const flagsBody = JSON.stringify({
  flags: {
    beta: { key: "beta", enabled: true },
    color: { key: "color", enabled: true, variant: "blue", metadata: { id: 1, version: 1, payload: '{"hex":"#00f"}' } },
  },
});

const api = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  response.setHeader("Access-Control-Allow-Origin", request.headers.origin ?? "*");
  response.setHeader("Access-Control-Allow-Headers", request.headers["access-control-request-headers"] ?? "");
  response.setHeader("Access-Control-Expose-Headers", "X-Teapot, Retry-After");
  if (request.method === "OPTIONS") return response.end();

  const path = request.url;
  const seen = requests.filter((r) => r.path === path).length;
  if (request.method === "POST") {
    const raw = Buffer.concat(chunks);
    const plain = request.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw;
    const body = JSON.parse(plain);
    requests.push({ path, headers: request.headers, body });
  }
  const reply = (status, body, headers = {}) => response.writeHead(status, headers).end(body);
  if (path === "/headers") return reply(418, "short and stout", { "X-Teapot": "yes" });
  if (path === "/large") return reply(200, "0123456789".repeat(30_000));
  if (path === "/slow" || path === `/stuck${CAPTURE}`) return setTimeout(() => reply(200, "late"), 2_000);
  if (path === `/flaky${CAPTURE}` && seen === 0) return reply(503, "", { "Retry-After": "1" });
  if (path === `/moved${CAPTURE}`) return reply(307, "", { Location: `/arrived${CAPTURE}` });
  if (path === `/away${CAPTURE}`) return reply(307, "", { Location: `http://localhost:${api.address().port}/elsewhere` });
  if (path === "/flags-up/flags/?v=4") return reply(200, flagsBody);
  if (path === "/down/flags/?v=4") return reply(500, "");
  reply(200, '{"results":{}}');
});

await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
const input = { names, host: `http://127.0.0.1:${api.address().port}` };
const work = await mkdtemp(join(tmpdir(), "posthog-web-"));
await copyFile(wasm, join(work, "cases.wasm"));
for (const file of ["posthog.js", "posthog-async.js", "posthog-instance.js", "posthog-crash.js", "posthog-wasi.js"]) await copyFile(new URL(`web/${file}`, root), join(work, file));
for (const file of ["worker.js", "async.js", "cli.mjs", "wasi.mjs", "workerd.mjs", "workerd.capnp"]) {
  await copyFile(new URL(`web/browser/${file}`, root), join(work, file));
}

/** Starts `command`, and stops it once `results` settles or a minute has passed. */
async function during(args, results, stdio = ["ignore", "pipe", "inherit"]) {
  const child = spawn(command, args, { stdio, env: { ...process.env, TZ: "America/Sao_Paulo" } });
  const exited = new Promise((resolve) => child.once("close", resolve));
  child.once("error", (error) => console.error(String(error)));
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, 60_000, { host: "gave no result within 60 s" })));
  try {
    return await Promise.race([results(child), late]);
  } finally {
    clearTimeout(timer);
    child.kill();
    await exited;
  }
}

const served = ["cases.wasm", "posthog.js", "posthog-async.js", "posthog-instance.js", "posthog-crash.js", "worker.js", "async.js"];

async function inBrowser() {
  let finish;
  const finished = new Promise((resolve) => (finish = resolve));
  const scripts = {
    worker: `const worker = new Worker("worker.js", { type: "module" });
      worker.onmessage = ({ data }) => done(data);
      worker.onerror = ({ message }) => done({ worker: message });
      worker.postMessage(input);`,
    page: `import { runCases } from "./async.js";
      let ticks = 0;
      setInterval(() => ticks++, 50);
      const results = await runCases(await WebAssembly.compileStreaming(fetch("cases.wasm")), input.names, input.host);
      done({ ...results, "the page stays responsive": ticks > 10 ? "ok" : "failed" });`,
  };
  const page = createServer(async (request, response) => {
    if (request.url === "/done") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      response.end();
      return finish(JSON.parse(Buffer.concat(chunks)));
    }
    if (request.url === "/") {
      return response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><script type="module">
        const done = (results) => fetch("/done", { method: "POST", body: JSON.stringify(results) });
        window.onunhandledrejection = ({ reason }) => done({ page: String(reason) });
        const input = ${JSON.stringify(input)};
        ${scripts[host]}
      </script>`);
    }
    const name = request.url.slice(1);
    if (!served.includes(name)) return response.writeHead(404).end();
    const type = name.endsWith(".wasm") ? "application/wasm" : "text/javascript";
    response.writeHead(200, { "Content-Type": type }).end(await readFile(join(work, name)));
  });
  await new Promise((resolve) => page.listen(0, "localhost", resolve));
  const url = `http://localhost:${page.address().port}/`;
  const profile = await mkdtemp(join(tmpdir(), "posthog-web-profile-"));
  let args = ["--headless=new", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", url];
  if (/firefox/i.test(command)) {
    await writeFile(join(profile, "user.js"), 'user_pref("datareporting.policy.dataSubmissionEnabled", false);\n');
    args = ["--headless", "--no-remote", "--profile", profile, url];
  }
  const results = await during(args, () => finished, "ignore");
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  page.closeAllConnections();
  page.close();
  return results;
}

async function printed(child) {
  let output = "";
  for await (const chunk of child.stdout) output += chunk;
  return JSON.parse(output.trim().split("\n").at(-1) || '{"host":"printed nothing"}');
}

async function fromWorkerd() {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch("http://127.0.0.1:8798/", { method: "POST", body: JSON.stringify(input) });
      return response.ok ? await response.json() : { host: await response.text() };
    } catch (error) {
      if (attempt === 50) return { host: String(error) };
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

const fromCli = () => during([...commandArgs, join(work, `${host}.mjs`), join(work, "cases.wasm"), JSON.stringify(input)], printed);
const hosts = {
  worker: inBrowser,
  page: inBrowser,
  cli: fromCli,
  wasi: fromCli,
  workerd: () => during(["serve", join(work, "workerd.capnp")], fromWorkerd, ["ignore", "ignore", "inherit"]),
};
const results = await hosts[host]();
await rm(work, { recursive: true, force: true });
api.closeAllConnections();
api.close();

const sentTo = (path) => requests.filter((r) => r.path === path);
const events = (path) => sentTo(path).map((r) => r.body.batch.map((e) => e.event).join());
const check = (name, passed) => (results[name] = passed ? "ok" : "failed");
const attempts = sentTo(`/flaky${CAPTURE}`);
check("retry resends the same request", attempts.length === 2
  && attempts[0].headers["posthog-request-id"] === attempts[1].headers["posthog-request-id"]
  && attempts.map((r) => r.headers["posthog-attempt"]).join() === "1,2");
check("events are gzipped and keep their text", attempts[0]?.headers["content-encoding"] === "gzip"
  && attempts[0].body.batch[0].properties.name === "José 🎄");
check("requests carry the token and SDK version", attempts[0]?.headers.authorization === "Bearer phc_test"
  && /^posthog-blood\/\d/.test(attempts[0].headers["posthog-sdk-info"]));
check("a full queue is sent first", events(`/queue${CAPTURE}`).join(" ") === "One,Two Three Four");
if (host !== "worker" && host !== "wasi") check("a kept client sends at its interval and at shutdown", events(`/kept${CAPTURE}`).join(" ") === "test test"
  && sentTo("/kept/i/v1/logs?token=phc_test").length === 2 && sentTo("/kept/i/v1/traces").length === 2);
check("a logged error is sent once", events(`/log${CAPTURE}`).join() === "$exception");
const logged = sentTo("/logs/i/v1/logs?token=phc_test");
check("a log record is sent once", logged.length === 1 && logged[0].body.resourceLogs[0].scopeLogs[0].logRecords[0].body.stringValue === "started");
const traced = sentTo("/traces/i/v1/traces");
const { resource, scopeSpans } = traced[0]?.body.resourceSpans[0] ?? {};
const spans = Object.fromEntries((scopeSpans?.[0].spans ?? []).map((span) => [span.name, span]));
check("spans are sent once, with their parent and service", traced.length === 1 && traced[0].headers.authorization === "Bearer phc_test"
  && spans.pay?.parentSpanId === spans.checkout?.spanId && spans.pay?.traceId === spans.checkout?.traceId && spans.checkout?.spanId.length === 16
  && resource.attributes.some((a) => a.key === "service.name" && a.value.stringValue === "web"));
check("an outage is given time to pass", events(`/stuck${CAPTURE}`).join(" ") === "One One,Two");
// A browser hides redirects from a page, and follows them for a worker whatever the SDK wants.
check("redirects within the origin are followed", sentTo(`/arrived${CAPTURE}`).length === (host === "page" ? 0 : 1));
if (host !== "worker") check("nothing follows a redirect to another origin", sentTo("/elsewhere").length === 0);
const browser = host === "worker" || host === "page";
check("PostHog learns whether this is a browser", sentTo("/flags-up/flags/?v=4")[0]?.body.evaluation_runtime === (browser ? "client" : "server")
  && attempts[0]?.body.batch[0].properties.$is_server === !browser);
check("flag reads are reported", events(`/flags-up${CAPTURE}`).join() === "$feature_flag_called,$feature_flag_called,$feature_flag_called");

for (const [name, result] of Object.entries(results)) console.log(`${result === "ok" ? "✓" : "✗"} ${name}${result === "ok" ? "" : `: ${result}`}`);
process.exit(Object.keys(results).length >= names.length && Object.values(results).every((r) => r === "ok") ? 0 : 1);
