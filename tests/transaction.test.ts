import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { commitStaged } from "../src/gate/transaction.js";
import { applyWrite, applyWriteReviewed } from "../src/gate/apply.js";
import { readFindings } from "../src/telemetry/findings-log.js";
import { plan } from "./v04-helpers.js";
import { proposeWrite } from "../src/engine/runway-gate.js";
import { evaluateHook } from "../src/hook.js";
import { makeProject, removeProject } from "./helpers.js";
const roots: string[] = [];
function project() { const root = makeProject(); roots.push(root); fs.mkdirSync(path.join(root, "src")); return root; }
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(removeProject); });
it("returns verifiable evidence from the public write gate", () => {
  const root = project();
  const content = "export const ready = true;\n";
  const result = proposeWrite({ root, path: "src/new.ts", content });
  expect(result.written).toBe(true);
  expect(result.evidence).toMatchObject({ verified: true, beforeSha256: null, afterSha256: createHash("sha256").update(content).digest("hex"), bytes: Buffer.byteLength(content) });
  expect(fs.readdirSync(path.join(root, "src"))).toEqual(["new.ts"]);
});
it("rejects stale writes without changing the target", () => {
  const root = project();
  fs.writeFileSync(path.join(root, "src/a.ts"), "concurrent");
  expect(() => commitStaged(root, "src/a.ts", "original", "replacement")).toThrow("STALE_WRITE");
  expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe("concurrent");
  expect(fs.readdirSync(path.join(root, "src"))).toEqual(["a.ts"]);
});
it("leaves the original intact and cleans staging after rename failure", () => {
  const root = project();
  fs.writeFileSync(path.join(root, "src/a.ts"), "original", { mode: 0o755 });
  vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("injected failure"); });
  expect(() => commitStaged(root, "src/a.ts", "original", "replacement")).toThrow("injected");
  expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe("original");
  expect(fs.readdirSync(path.join(root, "src"))).toEqual(["a.ts"]);
});
it("preserves executable mode and isolates hardlink aliases", () => {
  const root = project();
  const target = path.join(root, "src/a.ts");
  fs.writeFileSync(target, "original", { mode: 0o755 });
  fs.linkSync(target, path.join(root, "src/alias.ts"));
  commitStaged(root, "src/a.ts", "original", "replacement");
  expect(fs.statSync(target).mode & 0o777).toBe(0o755);
  expect(fs.readFileSync(path.join(root, "src/alias.ts"), "utf8")).toBe("original");
});
it("refuses an existing cooperative lock", () => {
  const root = project();
  const digest = createHash("sha256").update("src/a.ts").digest("hex").slice(0, 24);
  const lock = path.join(root, "src", `.ctc-${digest}.lock`);
  fs.writeFileSync(lock, "owner");
  expect(() => commitStaged(root, "src/a.ts", null, "replacement")).toThrow();
  expect(fs.readFileSync(lock, "utf8")).toBe("owner");
  expect(fs.existsSync(path.join(root, "src/a.ts"))).toBe(false);
});
it("fails closed on native notebook mutation", () => {
  expect(evaluateHook({ tool_name: "NotebookEdit", tool_input: {} }).permission).toBe("deny");
});
it("keeps the hook anchored to cwd when an absolute path points into another project", () => {
  const root = project();
  const outside = project();
  const target = path.join(outside, "src/ready.ts");
  expect(evaluateHook({ cwd: root, tool_name: "Write", tool_input: { file_path: target, content: "export const ready = true;\n" } }).permission).toBe("deny");
  expect(fs.existsSync(target)).toBe(false);
});

it("holds a reviewed write if another agent changes the file during model review", async () => {
  const root = project();
  const target = path.join(root, "src/a.ts");
  fs.writeFileSync(target, "export const ready = false;\n");
  const result = await applyWriteReviewed(root, { path: "src/a.ts", content: "export const ready = true;\n", plan: plan() }, {
    client: async () => {
      fs.writeFileSync(target, "export const concurrent = true;\n");
      return JSON.stringify({ findings: [] });
    },
  });
  expect(result.written).toBe(false);
  expect(result.violations.some(v => v.code === "WRITE_CONFLICT")).toBe(true);
  expect(fs.readFileSync(target, "utf8")).toContain("concurrent");
  expect(readFindings(root).some(f => f.decision === "cleared")).toBe(false);
});

it("preserves exact existing permissions even under a restrictive umask", () => {
  const root = project(); const target = path.join(root, "src/mode.ts");
  fs.writeFileSync(target, "original"); fs.chmodSync(target, 0o777);
  const previous = process.umask(0o077);
  try { commitStaged(root, "src/mode.ts", "original", "replacement"); }
  finally { process.umask(previous); }
  expect(fs.statSync(target).mode & 0o777).toBe(0o777);
});
it("does not overwrite non-text bytes after a lossy snapshot", () => {
  const root = project(); const target = path.join(root, "src/binary.ts");
  const bytes = Buffer.from([0xff, 0, 0xfe]); fs.writeFileSync(target, bytes);
  expect(() => commitStaged(root, "src/binary.ts", bytes.toString("utf8"), "replacement")).toThrow("STALE_WRITE");
  expect(fs.readFileSync(target)).toEqual(bytes);
});
it("reports cleanup failure without denying an already verified commit", () => {
  const root = project(); const remove = fs.rmSync;
  vi.spyOn(fs, "rmSync").mockImplementation((file, options) => {
    if (String(file).endsWith(".lock")) throw new Error("lock cleanup denied");
    remove(file, options);
  });
  const result = commitStaged(root, "src/a.ts", null, "ready");
  expect(result).toMatchObject({ verified: true, cleanupWarnings: ["lock cleanup denied"] });
  expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe("ready");
});
it("both public write paths report a committed but unverified target honestly", () => {
  const root = project(); const rename = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => { rename(from, to); fs.writeFileSync(to, "concurrent"); });
  const content = "export const ready = true;\n";
  const legacy = proposeWrite({ root, path: "src/legacy.ts", content });
  const spec = applyWrite(root, { path: "src/spec.ts", content, plan: plan() });
  for (const result of [legacy, spec]) {
    expect(result).toMatchObject({ cleared: false, written: true });
    expect(result.evidence).toBeUndefined();
    expect(result.violations.some(v => v.code === "COMMIT_UNVERIFIED")).toBe(true);
  }
  expect(readFindings(root).some(f => f.decision === "cleared")).toBe(false);
});
