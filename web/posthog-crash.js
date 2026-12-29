// The one-based trap codes in Blood's freestanding WebAssembly runtime.
const traps = [
  "integer_overflow", "division_by_zero", "shift_out_of_bounds", "bounds_check",
  "requires_violation", "ensures_violation", "arena_out_of_memory", "step_budget_exceeded",
  "assertion_failed", "utf8_boundary", "heap_budget_exceeded", "callback_off_thread",
  "host_memory_limit", "host_depth_limit", "buffer_copy_budget_exceeded", "host_step_limit",
  "empty_read", "use_after_free", "double_free", "change_under_view", "deadlock",
];

function trapDetails(app, pointer) {
  if (!pointer || !app.memory || pointer + 16 > app.memory.buffer.byteLength) return {};
  // Four little-endian words: kind, expression, function id (or pointer), name length.
  const data = new DataView(app.memory.buffer, pointer, 16);
  const code = data.getUint32(0, true);
  if (!code) return {};
  const expression = data.getUint32(4, true);
  const details = { blood_trap_code: code };
  if (expression !== 0xffffffff) details.blood_expression_id = expression;
  if (!data.getUint32(12, true)) details.blood_function_id = data.getUint32(8, true);
  return details;
}

function crashProperties(error, details) {
  const code = details.blood_trap_code;
  const type = code === 255 ? "uncaught_failure" : traps[code - 1] ?? "WebAssembly.RuntimeError";
  const exception = {
    type, value: type,
    mechanism: { type: "trap", handled: false, synthetic: false, exception_id: 0 },
  };
  // Only Blood symbols, never the JS stack, arguments, URLs or raw error text.
  const frames = [];
  for (const line of (error.stack ?? "").split("\n", 129)) {
    const name = /blood\$([\w.]+)\$[0-9a-f]+/.exec(line)?.[1];
    if (name) frames.push({ platform: "custom", lang: "blood", function: name, resolved: true, in_app: !name.startsWith("std.") });
  }
  if (frames.length) exception.stacktrace = { type: "raw", frames: frames.reverse() };
  return { $exception_list: [exception], $exception_level: "fatal", $exception_source: "blood.wasm", ...details };
}

/**
 * Run one call and send escaping Wasm traps to a separate host-side capture function.
 * Pass the instance's exports, a function that invokes the export and a capture(event, properties).
 * The original trap is rethrown. Discard the failed instance.
 */
export async function superviseWasm(app, run, capture) {
  const pointer = app.__blood_last_trap_ptr?.() >>> 0;
  try {
    return await run();
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      try {
        await capture("$exception", crashProperties(error, trapDetails(app, pointer)));
      } catch {
        // Reporting must not mask the crash.
      }
    }
    throw error;
  }
}
