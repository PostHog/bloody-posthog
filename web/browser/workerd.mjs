import module from "./cases.wasm";
import { runCases } from "./async.js";

export default {
  async fetch(request) {
    const { names, host } = await request.json();
    return Response.json(await runCases(module, names, host));
  },
};
