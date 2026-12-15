import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { analyzeRequirements, discoveryQuestions } from "../src/intelligence/discovery.js";
import { recommendArchitecture } from "../src/intelligence/architecture.js";
import { buildBlueprint, tasksFromBlueprint, validateBlueprint } from "../src/intelligence/blueprint.js";
import { exportBundle, bundleToMarkdown } from "../src/intelligence/export.js";
import { runPipeline } from "../src/intelligence/pipeline.js";
import type { ProjectVision } from "../src/intelligence/schemas.js";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ctc-pipeline-"));
}

function vision(overrides: Partial<ProjectVision> = {}): ProjectVision {
  return {
    id: "vision",
    version: 1,
    title: "Settlement console",
    rawIdea: "A web dashboard where finance teams sign in, review settlement records, and pay invoices.",
    audience: ["finance teams"],
    outcomes: ["Settlements are reviewed without spreadsheet exports"],
    requirements: [
      { id: "req-read", text: "The console is read-only for auditors.", kind: "confirmed", priority: "must", source: "interview" },
      { id: "req-write", text: "Finance users can write adjustments and create invoices.", kind: "confirmed", priority: "must", source: "interview" },
      { id: "req-auth", text: "Users authenticate with SSO.", kind: "confirmed", priority: "must", source: "interview" },
    ],
    preferredImplementation: "TypeScript",
    contradictions: [],
    omissions: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("intelligence discovery", () => {
  it("detects contradictions, omissions, and missing discovery answers", () => {
    const empty = vision({ audience: [], outcomes: [], requirements: [], preferredImplementation: "" });
    const analysis = analyzeRequirements(vision());
    expect(analysis.contradictions.join(" ")).toMatch(/read-only vs write/);
    expect(analysis.omissions.join(" ")).toMatch(/Payment|Security|Accessibility/);
    expect(analysis.counts.confirmed).toBe(3);
    const questions = discoveryQuestions(empty);
    expect(questions.map((item) => item.id)).toEqual(expect.arrayContaining(["audience", "outcomes", "requirements", "stack"]));
  });
});

describe("intelligence architecture", () => {
  it("recommends a stack and never marks registry facts as verified", () => {
    const recommendation = recommendArchitecture(vision());
    const categories = recommendation.decisions.map((decision) => decision.id);
    expect(categories).toEqual(expect.arrayContaining(["adr-frontend", "adr-auth", "adr-database", "adr-testing"]));
    expect(recommendation.verifiedCount).toBe(0);
    expect(recommendation.unverifiedCount).toBeGreaterThan(0);
    expect(recommendation.technologies.every((tech) => tech.verified === false)).toBe(true);
  });

  it("asks for discovery instead of inventing architecture for an empty vision", () => {
    const recommendation = recommendArchitecture(
      vision({ title: "Untitled idea", rawIdea: "", audience: [], outcomes: [], requirements: [], preferredImplementation: "" }),
    );
    expect(recommendation.needsDiscovery).toBe(true);
    expect(recommendation.decisions).toHaveLength(0);
    expect(recommendation.questions.length).toBeGreaterThan(0);
  });
});

describe("intelligence blueprint", () => {
  it("builds a valid blueprint and drafts scoped tasks", () => {
    const input = vision();
    const recommendation = recommendArchitecture(input);
    const blueprint = buildBlueprint({ id: "blueprint-vision", vision: input, recommendation });
    expect(validateBlueprint(blueprint)).toEqual([]);
    expect(blueprint.nodes.some((node) => node.view === "requirements")).toBe(true);
    expect(blueprint.edges.some((edge) => edge.kind === "implements")).toBe(true);
    const tasks = tasksFromBlueprint(blueprint, input, { allowedGlobs: ["src/**", "tests/**"] });
    expect(tasks.length).toBeGreaterThanOrEqual(3);
    expect(tasks.every((task) => task.scope.allowedGlobs.join(",") === "src/**,tests/**")).toBe(true);
    expect(tasks.every((task) => task.verification.filter((check) => check.mandatory).length >= 3)).toBe(true);
  });

  it("reports duplicate nodes", () => {
    const input = vision();
    const blueprint = buildBlueprint({ id: "blueprint-vision", vision: input, recommendation: recommendArchitecture(input) });
    const broken = { ...blueprint, nodes: [...blueprint.nodes, blueprint.nodes[0]!] };
    expect(validateBlueprint(broken).join(" ")).toMatch(/Duplicate node id/);
  });
});

describe("intelligence pipeline", () => {
  it("compiles and persists a vision end to end", () => {
    const root = tempRoot();
    const result = runPipeline(root, vision(), { allowedGlobs: ["src/**", "tests/**"] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.blueprintErrors).toEqual([]);
    expect(result.result.plan.tasks.length).toBeGreaterThan(0);
    expect(result.result.schedule.waves.length).toBeGreaterThan(0);
    expect(result.result.design.tokens.length).toBeGreaterThan(0);
    expect(result.result.market.seo.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(root, ".ctc", "intelligence", "vision", "vision.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".ctc", "intelligence", "flightplan", "active.json"))).toBe(true);
    const bundle = exportBundle(root);
    expect(bundle.vision).toHaveLength(1);
    expect(bundle.blueprint).toHaveLength(1);
    expect(bundle.flightplans).toHaveLength(1);
    expect(bundleToMarkdown(bundle)).toContain("Settlement console");
  });

  it("refuses to compile an empty vision", () => {
    const result = runPipeline(tempRoot(), vision({ title: "Untitled idea", rawIdea: "", audience: [], outcomes: [], requirements: [], preferredImplementation: "" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toMatch(/discovery/i);
  });
});
