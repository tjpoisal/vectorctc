import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installGatedAgent } from "../src/universal/agents-gated.js";

const roots: string[] = [];
function project(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctc-install-"));
  roots.push(root);
  return root;
}
function write(root: string, name: string, value: unknown): void {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}
function read(root: string, name: string) {
  return JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
describe("agent installer preserves user security settings", () => {
  it("preserves Claude hooks and denials on repeated non-strict install", () => {
    const root = project();
    const hook = { matcher: "Bash", hooks: [{ type: "command", command: "custom-check" }] };
    write(root, ".claude/settings.json", { hooks: { PreToolUse: [hook] }, permissions: { deny: ["Write", "Bash"] } });
    installGatedAgent(root, "claude", ["ctc"], false);
    installGatedAgent(root, "claude", ["ctc"], false);
    const settings = read(root, ".claude/settings.json");
    expect(settings.hooks.PreToolUse).toHaveLength(2);
    expect(settings.hooks.PreToolUse[0]).toEqual(hook);
    expect(settings.permissions.deny).toEqual(["Write", "Bash"]);
  });
  it("preserves Cursor hooks without duplicating CTC hooks", () => {
    const root = project();
    const hook = { command: "custom-check", matcher: "Write" };
    write(root, ".cursor/hooks.json", { version: 1, hooks: { preToolUse: [hook] } });
    installGatedAgent(root, "cursor", ["ctc"], false);
    installGatedAgent(root, "cursor", ["ctc"], false);
    expect(read(root, ".cursor/hooks.json").hooks.preToolUse).toEqual([hook, { command: "ctc hook --cursor", matcher: "Write" }]);
  });
  it("refuses to replace malformed JSON", () => {
    const root = project();
    const file = path.join(root, ".mcp.json");
    fs.writeFileSync(file, "{ invalid");
    expect(() => installGatedAgent(root, "claude", ["ctc"], false)).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("{ invalid");
  });
});
