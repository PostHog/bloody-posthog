// Runs scripts/supervise as a real process and checks what `supervise` reports.
// Usage: node scripts/test-supervise.mjs <supervised executable> <posthog-supervise executable> [--oom]
// `--oom` runs out of memory in services with a limit, which takes Linux, systemd and sudo.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";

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

/** Where the record of the PDB file is in a Windows program: `RSDS`, a GUID and an age. */
function pdbRecord(program) {
  for (let at = program.indexOf("RSDS"); at >= 0; at = program.indexOf("RSDS", at + 1)) {
    if (/^[^\0]+\.pdb\0/i.test(program.toString("latin1", at + 24, at + 24 + 260))) return at;
  }
  throw new Error("the program names no PDB file");
}

/** Checks that the addresses are those of the program's own functions, by the PDB file next to it. */
function checkWindowsStack(name, event) {
  const program = readFileSync(process.argv[2]);
  const at = pdbRecord(program);
  const guid = [[3, 2, 1, 0], [5, 4], [7, 6], [8, 9], [10, 11, 12, 13, 14, 15]]
    .map((group) => group.map((i) => program.toString("hex", at + 4 + i, at + 5 + i)).join("")).join("-");
  const [image, ...others] = event?.properties.$debug_images ?? [];
  check(`${name}: the debug image is that of the program`, others.length === 0 && image?.type === "pe" && image.arch === "x86_64" &&
    image.debug_id === `${guid}-${program.readUInt32LE(at + 20).toString(16)}` &&
    image.image_size === program.readUInt32LE(program.readUInt32LE(60) + 80), image);
  const frames = event?.properties.$exception_list[0].stacktrace?.frames ?? [];
  const base = BigInt(image?.image_addr ?? 0);
  // As PostHog does, look up the call and not the address after it.
  const offsets = frames.map((frame) => BigInt(frame.instruction_addr ?? 0) - base - 1n);
  check(`${name}: every frame is inside the program`, frames.length > 1 && frames.every((frame) => frame.image_addr === image?.image_addr) &&
    offsets.every((offset) => offset > 0n && offset < BigInt(image?.image_size ?? 0)), { image, frames });
  const found = spawnSync("llvm-symbolizer", ["--relative-address", "--no-inlines", "--functions=linkage", `--obj=${process.argv[2]}`, ...offsets.map((offset) => `0x${offset.toString(16)}`)], { encoding: "utf8" });
  const functions = (found.stdout ?? "").split(/\r?\n\r?\n/).filter(Boolean).map((block) => block.split(/\r?\n/)[0]);
  const [main, run] = ["main", "run"].map((f) => functions.findIndex((found) => found.includes(`supervised_supervised.${f}`)));
  // PostHog lists the innermost frame last. That of a caught error is where it was captured.
  check(`${name}: the PDB file names the program's functions`, functions.length === frames.length && main >= 0 && run === main + 1 &&
    (!/^caught( |$)/.test(name) || run === functions.length - 1), { functions, error: String(found.error), stderr: found.stderr });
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
// Their frames are addresses, which PostHog resolves with the uploaded symbols.
for (const [how, count] of [["caught", 1], ["caught-worker", 2]]) {
  const seen = await run(how);
  check(`${how}: every exception is reported with a stack`, seen.status === 0 && seen.exceptions.length === count &&
    seen.exceptions.every((e) => e.mechanism.handled && e.stacktrace?.frames.length > 1), seen);
  if (windows) for (const event of events) checkWindowsStack(how, event);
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
await run("ordinary", [process.argv[2]], { WITH_CONTEXT: "yes" });
check("ordinary exit discards crash context", events.length === 0, events);

if (windows) {
  for (const how of ["trap", "exception"]) {
    await run(how);
    checkWindowsStack(how, events[0]);
  }
  // Copies without the PDB file next to them, as users get. The second does not name one either.
  const folder = mkdtempSync(join(tmpdir(), "supervised-"));
  const [alone, unnamed] = ["alone.exe", "unnamed.exe"].map((name) => join(folder, name));
  const program = readFileSync(process.argv[2]);
  writeFileSync(alone, program);
  program.write("none", pdbRecord(program));
  writeFileSync(unnamed, program);
  for (const how of ["caught", "trap"]) {
    await run(how, [alone]);
    checkWindowsStack(`${how} without the PDB file`, events[0]);
    if (how === "trap") {
      const site = events[0]?.properties.$exception_list[0].stacktrace?.frames.at(-1);
      check("trap without the PDB file: its function, file and line are kept", site?.function === "supervised.run" && site.filename.endsWith("main.blood") && site.lineno > 0 && site.inline, site);
    }
    const seen = await run(how, [unnamed]);
    check(`${how} without a PDB record: reported without addresses`, seen.exceptions.length === 1 && !events[0].properties.$debug_images &&
      !JSON.stringify(seen.exceptions).includes("instruction_addr") && (how === "trap" || !seen.exceptions[0].stacktrace), events);
  }
  rmSync(folder, { recursive: true, force: true });
}

const early = await run("trap", [process.argv[2]], { EARLY: "starting up\n" });
check("trap after early output: the stack is still reported", early.exceptions[0]?.stacktrace?.frames.length > 1 && !early.stderr.includes("posthog-supervised"), early);
const quiet = await run("trap", [process.argv[2]], { [windows ? "Blood_Backtrace" : "BLOOD_BACKTRACE"]: "0" });
check("trap with backtraces turned off: the backtrace is still printed", quiet.status === 101 && quiet.stderr.includes("backtrace:"), quiet);
const noisy = await run("noisy");
check("noisy: a process left behind does not hold up the report", noisy.status === 101 && noisy.exceptions.length === 1 && noisy.seconds < 25, noisy);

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
  const calm = await run("ignored", service(wrapper, "/usr/bin/true"));
  check("posthog-supervise reports nothing for one that did not", calm.status === 0 && calm.stderr === "", calm);
  const killed = await run("kill", service(supervised));
  check("kill in a service with a limit: nothing is reported", killed.status === 137 && killed.exceptions.length === 0, killed);
}

server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
