// Runs scripts/supervise as a real process and checks what `supervise` reports.
// Usage: node scripts/test-supervise.mjs <supervised executable> <posthog-supervise executable>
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

function run(how, command = [process.argv[2]], extra = {}) {
  events.length = 0;
  const env = { ...process.env, ...extra, MARK: "kept", POSTHOG_HOST: `http://127.0.0.1:${server.address().port}` };
  const child = spawn(command[0], [...command.slice(1), how], { env, stdio: ["ignore", "ignore", "pipe"] });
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
// Their frames are addresses, which PostHog resolves with the uploaded symbols.
for (const [how, count] of [["caught", 1], ["caught-worker", 2]]) {
  const seen = await run(how);
  check(`${how}: every exception has the stack of its thread`, seen.status === 0 && seen.exceptions.length === count &&
    seen.exceptions.every((e) => e.mechanism.handled && e.stacktrace?.frames.length > 1), seen);
}
const early = await run("trap", [process.argv[2]], { EARLY: "starting up\n" });
check("trap after early output: the stack is still reported", early.exceptions[0]?.stacktrace?.frames.length > 1 && !early.stderr.includes("posthog-supervised"), early);
const noisy = await run("noisy");
check("noisy: a process left behind does not hold up the report", noisy.status === 101 && noisy.exceptions.length === 1 && noisy.seconds < 25, noisy);

// Two supervisors, of which only the program's own may report. The other refuses the mock server's
// plain HTTP, and says so when it tries.
for (const [when, early] of [["", undefined], [" after early output", "starting up\n"], [" after an unfinished line", "starting up..."]]) {
  const extra = { POSTHOG_PROJECT_TOKEN: "phc_test", ...(early && { EARLY: early }) };
  const seen = await run("trap", [process.argv[3], process.argv[2]], extra);
  check(`wrapped${when}: the program's own supervisor reports, once`,
    seen.status === 101 && seen.exceptions.length === 1 && !seen.stderr.includes("http_not_allowed"), seen);
  check(`wrapped${when}: no greeting shows`, seen.stderr.includes("started kept -\n") && !seen.stderr.includes("posthog-supervised"), seen);
}

server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
