using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = .cases),
    (name = "internet", network = (allow = ["private"])),
  ],
  sockets = [(name = "http", address = "127.0.0.1:8798", http = (), service = "main")],
);

const cases :Workerd.Worker = (
  modules = [
    (name = "workerd.mjs", esModule = embed "workerd.mjs"),
    (name = "async.js", esModule = embed "async.js"),
    (name = "posthog-crash.js", esModule = embed "posthog-crash.js"),
    (name = "posthog-instance.js", esModule = embed "posthog-instance.js"),
    (name = "posthog-async.js", esModule = embed "posthog-async.js"),
    (name = "posthog.js", esModule = embed "posthog.js"),
    (name = "cases.wasm", wasm = embed "cases.wasm"),
  ],
  compatibilityDate = "2026-12-01",
);
