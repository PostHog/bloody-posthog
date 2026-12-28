// Runs scripts/supervise as a real process and checks what `supervise` reports.
// Usage: node scripts/test-supervise.mjs <supervised executable>
import { spawn } from "node:child_process";
import { createServer } from "node:http";

const events = [];
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  events.push(...JSON.parse(Buffer.concat(chunks)).batch);
  response.end('{"results":{}}');
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

function run(how) {
  events.length = 0;
  const env = { ...process.env, MARK: "kept", POSTHOG_HOST: `http://127.0.0.1:${server.address().port}` };
  const child = spawn(process.argv[2], [how], { env, stdio: ["ignore", "ignore", "pipe"] });
  const started = Date.now();
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  return new Promise((resolve) => child.once("exit", (status) => {
    child.stderr.destroy();
    resolve({ status, stderr, seconds: (Date.now() - started) / 1000, exceptions: events.map((e) => e.properties.$exception_list[0]) });
  }));
}

let failed = false;
function check(name, passed, seen) {
  if (!passed) failed = true;
  console.log(`${passed ? "✓" : "✗"} ${name}${passed ? "" : `: ${JSON.stringify(seen)}`}`);
}

const cases = [
  ["ordinary", 7, null],
  ["trap", 101, ["bounds_check", "trap"]],
  ["failure", 1, ["supervised.PayError", "failure"]],
  ["abort", 134, ["SIGABRT", "signal"]],
];
for (const [how, status, expected] of cases) {
  const seen = await run(how);
  const [exception] = seen.exceptions;
  check(`${how}: the status is passed on`, seen.status === status, seen);
  check(`${how}: stderr and the environment are, without what the supervisor adds`, seen.stderr.startsWith("started kept -\n"), seen);
  check(`${how}: ${expected ? "one exception is" : "nothing is"} reported`, expected
    ? seen.exceptions.length === 1 && exception.type === expected[0] && exception.mechanism.type === expected[1] && !exception.mechanism.handled
    : seen.exceptions.length === 0, seen);
}
const noisy = await run("noisy");
check("noisy: a process left behind does not hold up the report", noisy.status === 101 && noisy.exceptions.length === 1 && noisy.seconds < 25, noisy);

server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
