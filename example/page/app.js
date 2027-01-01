import posthog from "https://cdn.jsdelivr.net/npm/posthog-js@1.469.0/dist/module.js";
import { posthogInstance } from "/files/posthog-instance.js";

const $ = (id) => document.getElementById(id);
const settings = await (await fetch("/settings")).json();
const env = { POSTHOG_PROJECT_TOKEN: settings.token, POSTHOG_HOST: settings.host };

function note(where, kind, name, detail = "") {
  const row = document.createElement("li");
  row.className = kind;
  for (const text of [where, kind, detail ? `${name} · ${detail}` : name]) {
    row.append(Object.assign(document.createElement("span"), { textContent: text }));
  }
  $("activity").prepend(row);
}
const say = (text) => { $("status").textContent = text; };

// posthog-js knows the person, the session and the flags. The WebAssembly module reads them.
await new Promise((loaded) => {
  posthog.init(settings.token, {
    api_host: settings.host,
    defaults: "2026-01-30",
    // Without an answer at all, something in the browser has stopped the request.
    on_request_error: ({ statusCode }) => { if (!statusCode) $("blocked").hidden = false; },
    loaded,
  });
});
const ours = { run_id: settings.run_id, program: "bar-page-js" };
posthog.register(ours);
// A session replay sends these all the time.
posthog.on("eventCaptured", ({ event }) => event !== "$snapshot" && note("page js", "event", event));

// Says whom a request is about. posthog-js can do it with `tracing_headers`, which a script that
// loads later sets up: too late for the first menu.
const ask = (path, options = {}) => fetch(path, {
  ...options,
  headers: { "X-Bar": "1", "X-POSTHOG-DISTINCT-ID": posthog.get_distinct_id(), "X-POSTHOG-SESSION-ID": posthog.get_session_id() },
});

const module = await WebAssembly.compileStreaming(fetch("/files/bar.wasm"));
let app;
let tab;
// After a trap the instance is of no use, and a new one takes its place.
async function openTab() {
  app = await posthogInstance(module, { env, posthogJs: posthog, crashReports: true });
  tab = await app.call("open_tab", settings.run_id);
}
await openTab();

let drink = "classic";
// What the last order cost, for its receipt.
let paid = 0;

async function pick(id) {
  drink = id;
  const cents = Number(await app.call("add_drink", tab, drink, Number($("order").elements.spice.value)));
  for (const button of $("menu").children) button.ariaPressed = String(button.value === id);
  say(`$${(cents / 100).toFixed(2)}, ready to order.`);
  note("page wasm", "event", "Drink Added", drink);
}

async function showMenu() {
  const menu = await (await ask("/menu")).json();
  $("flags").textContent = menu.flags_error
    ? `Flags are missing: ${menu.flags_error}`
    : `Layout: ${menu.layout}, ${menu.columns} column(s). One-tap checkout: ${menu.one_tap ? "on" : "off"}.`;
  $("menu").className = menu.layout;
  $("menu").style.setProperty("--columns", menu.columns);
  $("menu").replaceChildren(...menu.drinks.map(({ id, name, cents }) => {
    const button = Object.assign(document.createElement("button"), { value: id, textContent: `${name} $${(cents / 100).toFixed(2)}` });
    button.addEventListener("click", () => pick(id));
    return button;
  }));
}

async function order(spice) {
  const { note: text, card } = Object.fromEntries(new FormData($("order")));
  const guest = posthog.get_distinct_id();
  const body = { drink, spice, note: text, card: card ?? "" };
  const status = await app.call("send_order", tab, location.origin, JSON.stringify(body));
  note("page wasm", "span", "order", `HTTP ${status || "none"}`);
  say({ 200: "Cheers! Your drink is served.", 402: "Your card was declined.", 502: "The kitchen did not answer.", 0: "The bar did not answer." }[status] ?? `HTTP ${status}`);
  const price = Number(await app.call("price", body.drink, spice));
  // Somebody else may have signed in meanwhile.
  if (guest !== posthog.get_distinct_id()) return;
  if (status === 200) paid = price;
  $("receipt").disabled = status !== 200;
}

$("sign-in").addEventListener("submit", async (event) => {
  event.preventDefault();
  const { name, email } = Object.fromEntries(new FormData(event.target));
  const user = `guest-${encodeURIComponent(name.toLowerCase())}-${settings.run_id}`;
  // Another guest at the same table is another person, with a session of their own.
  if (posthog.get_property("$user_state") === "identified" && posthog.get_distinct_id() !== user) {
    posthog.reset();
    $("receipt").disabled = true;
    posthog.register(ours);
  }
  posthog.identify(user);
  posthog.group("org", "bloody-mary-bar");
  await ask("/sign-in", { method: "POST", body: JSON.stringify({ user, name, email, bar: "bloody-mary-bar" }) });
  $("who").textContent = `Signed in as ${user}`;
  await showMenu();
});

$("order").addEventListener("submit", (event) => {
  event.preventDefault();
  order(Number(event.target.elements.spice.value));
});
$("too-spicy").addEventListener("click", () => order(9));

// In a Web Worker the module needs no JSPI, so this works in every browser.
$("receipt").addEventListener("click", () => {
  // The worker has no posthog-js to ask, so the page does.
  if (posthog.has_opted_out_capturing()) return note("worker", "event", "Receipt Printed", "not sent: you opted out");
  const worker = new Worker("/files/worker.js", { type: "module" });
  worker.onmessage = ({ data }) => {
    note("worker", "event", "Receipt Printed", data.sent ? "sent" : "not sent");
    worker.terminate();
  };
  worker.postMessage({ module, env, user: posthog.get_distinct_id(), runId: settings.run_id, cents: paid });
});

$("taste").addEventListener("click", async () => {
  const queued = await app.call("taste", tab);
  note("page wasm", "event", "$exception", queued ? "TooSalty" : "not sent: you opted out");
});

$("shake").addEventListener("click", async () => {
  await app.flush();
  try {
    await app.call("shake", 99);
  } catch (error) {
    note("page wasm", "crash", "shake", error.message);
    await openTab();
  }
});

for (const [id, how] of [["spill", "trap"], ["segfault", "segfault"], ["oom", "oom"]]) {
  $(id).addEventListener("click", async () => {
    try {
      say(await (await ask("/spill", { method: "POST", body: how })).text());
    } catch {
      note("server", "crash", how, "posthog.supervise reports it");
      say("The bar is closed for a moment.");
    }
  });
}

$("cut").addEventListener("change", ({ target }) => ask("/line", { method: "POST", body: target.checked ? "cut" : "mend" }));
$("opt-out").addEventListener("change", ({ target }) => (target.checked ? posthog.opt_out_capturing() : posthog.opt_in_capturing()));

let seen = 0;
async function poll() {
  const activity = await fetch(`/activity?${seen}`).then((answer) => answer.json()).catch(() => undefined);
  // The server starts to count again after a crash.
  if (activity && activity.last_id < seen) {
    seen = 0;
    return poll();
  }
  $("queued").textContent = activity ? `${activity.queued} waiting in the server to be sent` : "The server is down";
  for (const entry of activity?.entries ?? []) {
    seen = entry.id;
    note("server", entry.kind, entry.name, entry.detail);
  }
  setTimeout(poll, 1000);
}

await showMenu();
poll();
document.body.dataset.ready = "true";
