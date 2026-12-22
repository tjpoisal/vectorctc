import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { normalizeConfig } from "../src/config/schema.js";
import { checkFile, checkFileReviewed } from "../src/universal/check.js";
import { baseConfig, makeProject, removeProject } from "./helpers.js";

const badExisting = [
  "export function computeTotal(values: number[]): number {",
  "  let total = 0;",
  "  for (const value of values) { total += value * 2; }",
  "  return total;",
  "}",
  "export function computeTotalAgain(values: number[]): number {",
  "  let total = 0;",
  "  for (const value of values) { total += value * 2; }",
  "  return total;",
  "}",
  "export const run = (code: string) => eval(code);",
  "",
].join("\n");

function projectWithBadFile(): string {
  const root = makeProject(baseConfig);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/bad.ts"), badExisting, "utf8");
  return root;
}

describe("CLI check parity with the MCP gate", () => {
  it("audits an existing file whole instead of diffing it against itself", () => {
    const root = projectWithBadFile();
    const outcome = checkFile(root, "src/bad.ts");
    expect(outcome.exitCode).toBe(2);
    const codes = "violations" in outcome.payload ? outcome.payload.violations.map((item) => item.code) : [];
    expect(codes).toContain("SAST_EVAL");
    removeProject(root);
  });

  it("checkFileReviewed reports the same existing-file findings", async () => {
    const root = projectWithBadFile();
    const outcome = await checkFileReviewed(root, "src/bad.ts");
    expect(outcome.exitCode).toBe(2);
    const codes = "violations" in outcome.payload ? outcome.payload.violations.map((item) => item.code) : [];
    expect(codes).toContain("SAST_EVAL");
    removeProject(root);
  });

  it("still clears a clean existing file", () => {
    const root = makeProject(baseConfig);
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/ok.ts"), "export const ready = true;\n", "utf8");
    expect(checkFile(root, "src/ok.ts").exitCode).toBe(0);
    removeProject(root);
  });
});

describe("headline rule defaults", () => {
  it("naming and phantom are on by default, explicit false still wins", () => {
    const { rules: _rules, ...withoutRules } = baseConfig;
    const config = normalizeConfig(withoutRules);
    expect(config.rules.naming.enabled).toBe(true);
    expect(config.rules.phantom.enabled).toBe(true);
    expect(config.rules.phantom.gate).toBe(true);

    const optedOut = normalizeConfig({
      ...baseConfig,
      rules: { naming: { enabled: false }, phantom: { enabled: false } },
    });
    expect(optedOut.rules.naming.enabled).toBe(false);
    expect(optedOut.rules.phantom.enabled).toBe(false);
  });
});
