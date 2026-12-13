import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { applyWrite } from "../src/gate/apply.js";
import { proposeWrite } from "../src/engine/runway-gate.js";
import { evaluateHook } from "../src/hook.js";
import { plan } from "./v04-helpers.js";
import { cleanSource, makeProject, removeProject } from "./helpers.js";
const roots: string[] = [];
function project() { const root = makeProject(); roots.push(root); return root; }
afterEach(() => roots.splice(0).forEach(removeProject));
it.each(["src/locked.ts", "ctc.config.json", ".ctc/policy.json", ".git/config"])("both write APIs deny protected path %s even inside a broad flight plan", file => {
  const root = project();
  const before = file === "ctc.config.json" ? fs.readFileSync(path.join(root, file), "utf8") : null;
  const legacy = proposeWrite({ root, path: file, content: cleanSource });
  const spec = applyWrite(root, { path: file, content: cleanSource, plan: plan({ allowedFileGlobs: ["**"] }) });
  for (const result of [legacy, spec]) {
    expect(result.written).toBe(false);
    expect(result.violations.some(v => v.code === "LOCKED_FILE")).toBe(true);
  }
  if (before !== null) expect(fs.readFileSync(path.join(root, file), "utf8")).toBe(before);
  else expect(fs.existsSync(path.join(root, file))).toBe(false);
});
it("denies native writes when the active flight plan is malformed", () => {
  const root = project();
  fs.mkdirSync(path.join(root, ".ctc"));
  fs.writeFileSync(path.join(root, ".ctc/flight-plan.json"), "invalid");
  const result = evaluateHook({ cwd: root, tool_name: "Write", tool_input: { file_path: "src/ready.ts", content: cleanSource } });
  expect(result.permission).toBe("deny");
  expect(result.reason).toContain("Active flight plan is invalid");
  expect(fs.existsSync(path.join(root, "src/ready.ts"))).toBe(false);
});
it("denies flight-plan writes when configured locks cannot be loaded, even in observe mode", () => {
  const root = project();
  fs.writeFileSync(path.join(root, "ctc.config.json"), "invalid");
  fs.mkdirSync(path.join(root, ".ctc"));
  fs.writeFileSync(path.join(root, ".ctc/policy.json"), JSON.stringify({ version: 1, mode: "observe" }));
  const result = applyWrite(root, { path: "src/ready.ts", content: cleanSource, plan: plan() });
  expect(result.written).toBe(false);
  expect(result.violations.some(v => v.code === "POLICY_FILE_INVALID")).toBe(true);
});
