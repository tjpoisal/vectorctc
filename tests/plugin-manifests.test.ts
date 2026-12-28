import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readJson<T>(relativePath: string): T {
  const raw = fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
  return JSON.parse(raw) as T;
}

function parseFrontmatter(content: string): Record<string, string> {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match?.[1]) {
    throw new Error("missing YAML frontmatter block");
  }
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) {
      throw new Error(`invalid YAML frontmatter line: ${line}`);
    }
    const key = trimmed.slice(0, colon).trim();
    let value = trimmed.slice(colon + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return fields;
}

const SECRET_PREFIX_PATTERNS = [
  /sk_live_[A-Za-z0-9]/,
  /sk_test_[A-Za-z0-9]/,
  /ghp_[A-Za-z0-9]{10,}/,
  /github_pat_[A-Za-z0-9_]{10,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

describe("plugin manifests and skills sync", () => {
  it("keeps plugin manifests and server.json versions aligned with package.json", () => {
    const pkg = readJson<{ version: string; license: string }>("package.json");
    const claudePlugin = readJson<{
      name: string;
      version: string;
      description: string;
      license: string;
      repository: string;
    }>(".claude-plugin/plugin.json");
    const cursorPlugin = readJson<{
      name: string;
      version: string;
      description: string;
      license: string;
      repository: string;
    }>(".cursor-plugin/plugin.json");
    const server = readJson<{
      $schema: string;
      version: string;
      repository: { url: string; source: string };
      packages: Array<{ identifier: string; version: string }>;
    }>("server.json");

    expect(claudePlugin.version).toBe(pkg.version);
    expect(cursorPlugin.version).toBe(pkg.version);
    expect(server.version).toBe(pkg.version);
    expect(server.packages[0]?.identifier).toBe("vectorctc");
    expect(server.packages[0]?.version).toBe(pkg.version);

    expect(claudePlugin.license).toBe("Apache-2.0");
    expect(cursorPlugin.license).toBe("Apache-2.0");
    expect(claudePlugin.repository).toBe("https://github.com/tjpoisal/vectorctc");
    expect(cursorPlugin.repository).toBe("https://github.com/tjpoisal/vectorctc");
    expect(server.$schema).toBe("https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json");
    expect(server.repository.url).toBe("https://github.com/tjpoisal/vectorctc");

    expect(claudePlugin.description.toLowerCase()).not.toContain("release candidate");
    expect(cursorPlugin.description.toLowerCase()).not.toContain("release candidate");
  });

  it("parses .claude-plugin/marketplace.json with a valid vectorctc plugin entry", () => {
    const marketplace = readJson<{
      name: string;
      owner: { name: string };
      plugins: Array<{ name: string; source: string; description: string }>;
    }>(".claude-plugin/marketplace.json");

    expect(marketplace.name.trim().length).toBeGreaterThan(0);
    expect(marketplace.owner.name.trim().length).toBeGreaterThan(0);
    expect(marketplace.plugins.length).toBeGreaterThan(0);

    const entry = marketplace.plugins.find((plugin) => plugin.name === "vectorctc");
    expect(entry).toBeDefined();
    expect(entry?.source.trim().length).toBeGreaterThan(0);
    expect(entry?.description.trim().length).toBeGreaterThan(0);
  });

  it("validates YAML frontmatter across all skills/*/SKILL.md files", () => {
    const skillsDir = path.join(repoRoot, "skills");
    const entries = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(entries.length).toBeGreaterThan(0);
    expect(entries).toContain("vectorctc-setup");
    expect(entries).toContain("vectorctc-speckit");

    for (const dirName of entries) {
      const skillFile = path.join(skillsDir, dirName, "SKILL.md");
      expect(fs.existsSync(skillFile)).toBe(true);
      const content = fs.readFileSync(skillFile, "utf8");
      const frontmatter = parseFrontmatter(content);
      expect(frontmatter.name).toBe(dirName);
      expect(frontmatter.description?.trim().length ?? 0).toBeGreaterThan(0);
    }
  });

  it("contains no hardcoded /Users/ paths or secret prefixes in manifests or skills", () => {
    const skillsDir = path.join(repoRoot, "skills");
    const skillFiles = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join("skills", entry.name, "SKILL.md"));

    const filesToCheck = [
      ".claude-plugin/plugin.json",
      ".claude-plugin/marketplace.json",
      ".cursor-plugin/plugin.json",
      "server.json",
      ...skillFiles,
    ];

    for (const relativePath of filesToCheck) {
      const content = fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
      expect(content, `${relativePath} should not contain /Users/`).not.toContain("/Users/");
      for (const pattern of SECRET_PREFIX_PATTERNS) {
        expect(pattern.test(content), `${relativePath} matched ${pattern}`).toBe(false);
      }
    }
  });
});
