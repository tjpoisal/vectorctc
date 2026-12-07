import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { installAgent } from "../src/universal/agents.js";
import { installGatedAgent } from "../src/universal/agents-gated.js";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
for (const gated of [false, true]) {
  for (const host of ["claude", "cursor"]) {
    it(`preserves existing ${host} hooks and is idempotent (gated=${gated})`, () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctc setup with spaces "));
      roots.push(root);
      const file = path.join(root, host === "claude" ? ".claude/settings.json" : ".cursor/hooks.json");
      const event = host === "claude" ? "PreToolUse" : "preToolUse";
      const custom = host === "claude" ? { matcher: "Write", hooks: [{ type: "command", command: "my-security-check" }] } : { command: "my-security-check", matcher: "Write" };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ hooks: { [event]: [custom] }, permissions: { deny: ["Write"] } }));
      const install = () => gated ? installGatedAgent(root, host, ["node", "/path with spaces/ctc.js"], false) : installAgent(root, host, ["node", "/path with spaces/ctc.js"]);
      install(); install();
      const settings = JSON.parse(fs.readFileSync(file, "utf8"));
      expect(settings.hooks[event]).toHaveLength(2);
      expect(settings.hooks[event][0]).toEqual(custom);
      expect(settings.permissions.deny).toContain("Write");
    });
  }
}
it("refuses malformed settings without overwriting their bytes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctc-invalid-")); roots.push(root);
  fs.mkdirSync(path.join(root, ".claude"));
  const file = path.join(root, ".claude/settings.json"); fs.writeFileSync(file, "{ user draft");
  expect(() => installGatedAgent(root, "claude", ["ctc"], false)).toThrow("invalid JSON");
  expect(fs.readFileSync(file, "utf8")).toBe("{ user draft");
});
