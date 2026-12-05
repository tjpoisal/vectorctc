import { afterEach, expect, it } from "vitest";
import { runSandbox } from "../src/behavior/sandbox.js";
afterEach(() => { delete process.env.CTC_BEHAVIOR_BUDGET_MS; });
it("does not attribute a terminated child's exit or output to the next request", () => {
  process.env.CTC_BEHAVIOR_BUDGET_MS = "1";
  const timedOut = runSandbox([{ code: "function spin() { while (true) {} }", names: ["spin"] }], [{ module: 0, ref: ["spin"], inputs: ["[]"] }]);
  expect(timedOut.ok).toBe(false);
  process.env.CTC_BEHAVIOR_BUDGET_MS = "5000";
  const recovered = runSandbox([{ code: 'function value() { return "new request"; }', names: ["value"] }], [{ module: 0, ref: ["value"], inputs: ["[]"] }]);
  expect(recovered.ok).toBe(true);
  expect(recovered.outputs).toEqual([[[JSON.stringify("new request"), true]]]);
});
