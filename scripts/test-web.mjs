// Runs web/browser in a browser against a mock server on another origin.
// Usage: node scripts/test-web.mjs <cases.wasm> <browser executable>
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const [wasm, browser] = process.argv.slice(2);
const names = ["headers", "large", "batch", "timeout", "refused", "bad url", "clock", "random", "retry", "queue", "outage", "flags", "flags down"];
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
    const body = JSON.parse(request.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw);
    requests.push({ path, headers: request.headers, body });
  }
  const reply = (status, body, headers = {}) => response.writeHead(status, headers).end(body);
  if (path === "/headers") return reply(418, "short and stout", { "X-Teapot": "yes" });
  if (path === "/large") return reply(200, "0123456789".repeat(30_000));
  if (path === "/slow" || path === `/stuck${CAPTURE}`) return setTimeout(() => reply(200, "late"), 2_000);
  if (path === `/flaky${CAPTURE}` && seen === 0) return reply(503, "", { "Retry-After": "1" });
  if (path === "/flags-up/flags/?v=4") return reply(200, flagsBody);
  if (path === "/down/flags/?v=4") return reply(500, "");
  reply(200, '{"results":{}}');
});

let finish;
const finished = new Promise((resolve) => (finish = resolve));
const files = {
  "/worker.js": ["text/javascript", new URL("web/browser/worker.js", root)],
  "/posthog.js": ["text/javascript", new URL("web/posthog.js", root)],
  "/cases.wasm": ["application/wasm", wasm],
};
const page = createServer(async (request, response) => {
  if (request.url === "/done") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    response.end();
    return finish(JSON.parse(Buffer.concat(chunks)));
  }
  if (files[request.url]) {
    const [type, file] = files[request.url];
    return response.writeHead(200, { "Content-Type": type }).end(await readFile(file));
  }
  const input = JSON.stringify({ names, host: `http://127.0.0.1:${api.address().port}` });
  response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><script type="module">
    const done = (results) => fetch("/done", { method: "POST", body: JSON.stringify(results) });
    const worker = new Worker("worker.js", { type: "module" });
    worker.onmessage = ({ data }) => done(data);
    worker.onerror = ({ message }) => done({ worker: message });
    worker.postMessage(${input});
  </script>`);
});

await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
await new Promise((resolve) => page.listen(0, "localhost", resolve));
const url = `http://localhost:${page.address().port}/`;
const profile = await mkdtemp(join(tmpdir(), "posthog-web-"));
let args = ["--headless=new", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", url];
if (/firefox/i.test(browser)) {
  await writeFile(join(profile, "user.js"), 'user_pref("datareporting.policy.dataSubmissionEnabled", false);\n');
  args = ["--headless", "--no-remote", "--profile", profile, url];
}
const child = spawn(browser, args, { stdio: "ignore", env: { ...process.env, TZ: "America/Sao_Paulo" } });
const timer = setTimeout(() => finish({ browser: "gave no result within 60 s" }), 60_000);
const results = await finished;
clearTimeout(timer);
const exited = new Promise((resolve) => child.once("exit", resolve));
child.kill();
await exited;
await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
api.closeAllConnections();
api.close();
page.closeAllConnections();
page.close();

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
check("an outage is given time to pass", events(`/stuck${CAPTURE}`).join(" ") === "One Two");
check("flag reads are reported", events(`/flags-up${CAPTURE}`).join() === "$feature_flag_called,$feature_flag_called,$feature_flag_called");

for (const [name, result] of Object.entries(results)) console.log(`${result === "ok" ? "✓" : "✗"} ${name}${result === "ok" ? "" : `: ${result}`}`);
process.exit(Object.keys(results).length >= names.length && Object.values(results).every((r) => r === "ok") ? 0 : 1);
