// Runs scripts/supervise as a real process and checks what `supervise` reports.
// Usage: node scripts/test-supervise.mjs <supervised executable> <posthog-supervise executable> [--oom]
// `--oom` runs out of memory in services with a limit, which takes Linux, systemd and sudo.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { resolve as resolvePath } from "node:path";

const events = [];
let refusals = 0;
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (refusals > 0) {
    refusals -= 1;
    response.writeHead(503).end();
    return;
  }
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

const windows = process.platform === "win32";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Stops the supervisor while the program runs, and returns whether the program ended as well. */
async function stop(command) {
  events.length = 0;
  const env = { ...process.env, POSTHOG_HOST: `http://127.0.0.1:${server.address().port}` };
  delete env.EARLY;
  const child = spawn(command[0], [...command.slice(1), "wait"], { env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  const pid = await new Promise((resolve, reject) => {
    child.once("exit", () => reject(new Error(`ended early: ${stderr}`)));
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      const found = /^pid (\d+)\n/m.exec(stderr);
      if (found) resolve(Number(found[1]));
    });
  });
  child.removeAllListeners("exit");
  child.kill();
  for (let i = 0; i < 50; i++) {
    await wait(100);
    try { process.kill(pid, 0); } catch { return { ended: true, reports: events.length }; }
  }
  // It ends on its own.
  return { ended: false, reports: events.length };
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
  ...(windows ? [["exception", 101, ["EXCEPTION_ACCESS_VIOLATION", "exception"]]] : [["kill", 137, null]]),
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
// Their frames are addresses, which PostHog resolves with the uploaded symbols. Windows has none.
for (const [how, count] of [["caught", 1], ["caught-worker", 2]]) {
  const seen = await run(how);
  check(`${how}: every exception is reported${windows ? "" : " with a stack"}`, seen.status === 0 && seen.exceptions.length === count &&
    seen.exceptions.every((e) => e.mechanism.handled && (windows ? !e.stacktrace : e.stacktrace?.frames.length > 1)), seen);
}
for (const how of ["trap", "failure", "abort"]) {
  const seen = await run(how, [process.argv[2]], { WITH_CONTEXT: "yes" });
  const steps = events[0]?.properties.$exception_steps;
  if (windows) {
    check(`${how}: crash context unavailable, report anonymous`, events.length === 1 &&
      events[0].options?.process_person_profile === false && !steps, events);
  } else {
    check(`${how}: only the explicit user and their steps accompany the crash`,
      events.length === 1 && events[0].distinct_id === "crash-user" &&
      steps?.length === 2 && steps[0].$message === "opened cart" && steps[1].$message === "paying ☃" &&
      steps.every(step => Number.isFinite(Date.parse(step.$timestamp))) && !JSON.stringify(events).includes("previous-"), events);
  }
  check(`${how}: context stays off stderr`, !/crash-user|previous-|opened cart|paying/.test(seen.stderr), seen);
}
await run("trap", [process.argv[2]], { WITH_CONTEXT: "clear" });
check("logout clears the person and steps", events.length === 1 && events[0].options?.process_person_profile === false &&
  !("$exception_steps" in events[0].properties), events);
if (!windows) {
  await run("trap", [process.argv[2]], { WITH_CONTEXT: "logs" });
  const steps = events[0]?.properties.$exception_steps;
  check("log records are crash steps", events.length === 1 && steps?.length === 3 && steps[2].$message === "checkout started" &&
    steps[2].items === 3 && steps[2].$level === "info", events);
}
await run("ordinary", [process.argv[2]], { WITH_CONTEXT: "yes" });
check("ordinary exit discards crash context", events.length === 0, events);

const early = await run("trap", [process.argv[2]], { EARLY: "starting up\n" });
check("trap after early output: the stack is still reported", early.exceptions[0]?.stacktrace?.frames.length > 1 && !early.stderr.includes("posthog-supervised"), early);
const quiet = await run("trap", [process.argv[2]], { [windows ? "Blood_Backtrace" : "BLOOD_BACKTRACE"]: "0" });
check("trap with backtraces turned off: the backtrace is still printed", quiet.status === 101 && quiet.stderr.includes("backtrace:"), quiet);
const noisy = await run("noisy");
check("noisy: a process left behind does not hold up the report", noisy.status === 101 && noisy.exceptions.length === 1 && noisy.seconds < 25, noisy);

// Runs a program with a terminal of 91 columns as its stderr, and prints what arrives there, after
// STALL seconds in which nobody reads it, as after Ctrl-S.
const terminal = `
import fcntl, os, pty, select, struct, subprocess, sys, termios, time
reader, writer = pty.openpty()
fcntl.ioctl(writer, termios.TIOCSWINSZ, struct.pack("HHHH", 33, 91, 0, 0))
program = subprocess.Popen(sys.argv[1:], stdin=writer, stderr=writer)
time.sleep(float(os.environ.get("STALL", "0")))
ended = False
while True:
    if select.select([reader], [], [], 0.05)[0]: sys.stderr.buffer.write(os.read(reader, 65536))
    elif ended: break
    else: ended = program.poll() is not None
if not termios.tcgetattr(writer)[3] & termios.ECHO: sys.stderr.write("left without echo")
sys.exit(program.wait())`;
if (!windows) {
  for (const [name, command] of [["terminal", [process.argv[2]]], ["wrapped terminal", [process.argv[3], process.argv[2]]]]) {
    const seen = await run("terminal", ["python3", "-c", terminal, ...command], { POSTHOG_PROJECT_TOKEN: "phc_test" });
    check(`${name}: the program has one of the same size, and its crash is reported once`, seen.status === 101 && seen.exceptions.length === 1 &&
      seen.exceptions[0].type === "bounds_check" && seen.exceptions[0].stacktrace?.frames.length > 1 &&
      seen.stderr.startsWith("started kept -\r\nterminal 33 91\r\nblood trap: ") && !seen.stderr.includes("\r\r"), seen);
  }
  const ordinary = await run("ordinary", ["python3", "-c", terminal, process.argv[2]]);
  check("terminal: nothing is lost when the program ends at once", ordinary.status === 7 && ordinary.stderr === "started kept -\r\n", ordinary);
  const hidden = await run("hidden", ["python3", "-c", terminal, process.argv[3], process.argv[2]]);
  check("terminal: a program can hide what is typed through stderr, and it shows again after a crash", hidden.stderr.startsWith("started kept -\r\n-echo\r\necho\r\nblood trap: ") && !hidden.stderr.includes("left without echo"), hidden);
  const stalled = await run("flood", ["python3", "-c", terminal, process.argv[2]], { STALL: "3" });
  check("terminal: a stopped one loses nothing", stalled.status === 101 && stalled.exceptions[0]?.type === "bounds_check" && stalled.stderr.includes("line-79-0123456789\r\nblood trap: "), { ...stalled, stderr: stalled.stderr.slice(-300) });
  const noTerminal = await run("terminal");
  check("a pipe stays a pipe", noTerminal.stderr.includes("no terminal\n") && noTerminal.exceptions.length === 1, noTerminal);
}

// A signal is passed on. Windows has none, and ends both.
const stopped = await stop([process.argv[2]]);
check("stopped: the program does not outlive its supervisor, and nothing is reported", stopped.ended && stopped.reports === 0, stopped);

// Two supervisors, of which only the program's own may report. The other refuses the mock server's
// plain HTTP, and says so when it tries.
for (const [when, early] of [["", undefined], [" after early output", "starting up\n"], [" after an unfinished line", "starting up..."]]) {
  const extra = { POSTHOG_PROJECT_TOKEN: "phc_test", ...(early && { EARLY: early }) };
  const seen = await run("trap", [process.argv[3], process.argv[2]], extra);
  check(`wrapped${when}: the program's own supervisor reports, once`,
    seen.status === 101 && seen.exceptions.length === 1 && !seen.stderr.includes("http_not_allowed"), seen);
  check(`wrapped${when}: no greeting shows`, seen.stderr.includes("started kept -\n") && !seen.stderr.includes("posthog-supervised"), seen);
}

if (process.argv.includes("--oom")) {
  const [supervised, wrapper] = process.argv.slice(2, 4).map((path) => resolvePath(path));
  // By default systemd stops the rest of the service, the supervisor, right after the kill. The
  // refusal makes the report take long enough for that.
  const service = (...command) => ["sudo", "systemd-run", "--quiet", "--wait", "--pipe", "--collect",
    "-p", "MemoryMax=64M", "-p", "MemorySwapMax=0", "-p", "OOMPolicy=stop", "-p", "RuntimeMaxSec=60", "-E", "MARK=kept", "-E", "POSTHOG_PROJECT_TOKEN=phc_test",
    "-E", `POSTHOG_HOST=http://127.0.0.1:${server.address().port}`, ...command];
  for (const [name, command] of [["oom", [supervised]], ["wrapped oom", [wrapper, supervised]]]) {
    refusals = 1;
    const seen = await run("oom", service(...command));
    const [exception] = seen.exceptions;
    check(`${name}: one exception is reported`, seen.exceptions.length === 1 && exception.type === "OutOfMemory"
      && !seen.stderr.includes("http_not_allowed") && exception.mechanism.type === "signal" && !exception.mechanism.handled, seen);
  }
  // A program without a supervisor of its own. The wrapper refuses the mock server's plain HTTP.
  const plain = await run("const hog = []; for (;;) hog.push(Buffer.alloc(1 << 20, 1));", service(wrapper, process.execPath, "-e"));
  check("posthog-supervise reports a program that ran out of memory", plain.stderr.includes("1 event(s) lost") && plain.stderr.includes("http_not_allowed"), plain);
  // Linux ends every process of the group, as Kubernetes asks for, except the supervisor.
  const group = 'echo 1 > "/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)/memory.oom.group" && exec "$0" "$@"';
  for (const [name, command] of [["group oom", [supervised]], ["wrapped group oom", [wrapper, supervised]]]) {
    const seen = await run("oom", service("-p", "OOMPolicy=continue", "sh", "-c", group, ...command));
    check(`${name}: one exception is reported`, seen.status === 137 && seen.exceptions.length === 1 && seen.exceptions[0].type === "OutOfMemory", seen);
  }
  const calm = await run("ignored", service(wrapper, "/usr/bin/true"));
  check("posthog-supervise reports nothing for one that did not", calm.status === 0 && calm.stderr === "", calm);
  const killed = await run("kill", service(supervised));
  check("kill in a service with a limit: nothing is reported", killed.status === 137 && killed.exceptions.length === 0, killed);
}

server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
