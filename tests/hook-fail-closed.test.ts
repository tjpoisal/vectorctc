import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { evaluateHook } from "../src/hook.js";
import { cleanSource, makeProject, removeProject } from "./helpers.js";
const roots: string[] = [];
afterEach(() => { roots.splice(0).forEach(removeProject); });
it("fails closed for absent or malformed hook envelopes but permits explicit read tools", () => {
  for (const payload of [null, [], "invalid", {}, { tool_name: "" }]) {
    expect(evaluateHook(payload).permission).toBe("deny");
  }
  expect(evaluateHook({ tool_name: "Read" }).permission).toBe("allow");
});
it("resolves relative edit paths from the client's working directory", () => {
  const root = makeProject(); roots.push(root);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/locked.ts"), cleanSource);
  const outcome = evaluateHook({ cwd: path.join(root, "src"), tool_name: "Write", tool_input: { file_path: "locked.ts", content: cleanSource } });
  expect(outcome.permission).toBe("deny");
  expect(outcome.payload?.file).toBe("src/locked.ts");
});
it("allows a scoped relative write from a nested cwd without performing the native edit", () => {
  const root = makeProject(); roots.push(root);
  fs.mkdirSync(path.join(root, "src"));
  const outcome = evaluateHook({ cwd: path.join(root, "src"), tool_name: "Write", tool_input: { file_path: "ready.ts", content: cleanSource } });
  expect(outcome.permission).toBe("allow");
  expect(outcome.payload?.file).toBe("src/ready.ts");
  expect(fs.existsSync(path.join(root, "src/ready.ts"))).toBe(false);
});
it("emits a native denial and exit 2 for empty CLI hook input", () => {
  const result = spawnSync(process.execPath, [path.resolve("dist/index.js"), "hook"], { input: "", encoding: "utf8" });
  expect(result.status).toBe(2);
  expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
});
