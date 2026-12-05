import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeRelative, PathEscapeError } from "../src/paths.js";

const roots: string[] = [];
function temp(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctc-path-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
describe("path isolation preflight", () => {
  it("accepts new paths and rejects traversal", () => {
    const root = temp();
    expect(normalizeRelative(root, "src/new.ts")).toBe("src/new.ts");
    expect(() => normalizeRelative(root, "../outside.ts")).toThrow(PathEscapeError);
  });
  it("rejects directory symlinks to outside and inside the project", () => {
    const root = temp();
    const outside = temp();
    fs.mkdirSync(path.join(root, "protected"));
    fs.symlinkSync(outside, path.join(root, "external"), "junction");
    fs.symlinkSync(path.join(root, "protected"), path.join(root, "alias"), "junction");
    expect(() => normalizeRelative(root, "external/new.ts")).toThrow(PathEscapeError);
    expect(() => normalizeRelative(root, "alias/new.ts")).toThrow(PathEscapeError);
  });
});
