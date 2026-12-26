import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import {
  blastRadius, blastSummaryForFile, buildGraph, diffGraphs, explainNode, graphPath,
  loadGraph, queryGraph, GraphResolveError,
} from "../src/graph/graph.js";
import { issueLicense } from "../src/license/license.js";
import { requireTier } from "../src/license/store.js";
import { createMcpServer } from "../src/mcp/server.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vctc-graph-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name: "fixture", version: "1.0.0", dependencies: { zod: "^4.0.0" },
  }));
  fs.writeFileSync(path.join(root, "src/util.ts"),
    "export function helper(x: number): number { return x + 1; }\nexport class Base { greet(): string { return 'hi'; } }\n");
  fs.writeFileSync(path.join(root, "src/app.ts"),
    "import { helper, Base } from './util.js';\nimport { z } from 'zod';\nexport class App extends Base {\n  run(): number { return helper(1); }\n}\nexport const schema = z.string();\n");
  fs.writeFileSync(path.join(root, "src/app.test.ts"),
    "import { App } from './app.js';\nexport const t = new App();\n");
  fs.writeFileSync(path.join(root, "README.md"), "# Fixture\nSee [app](src/app.ts).\n");
  fs.writeFileSync(path.join(root, "src/dup-a.ts"), "export function shared(): number { return 1; }\n");
  fs.writeFileSync(path.join(root, "src/dup-b.ts"), "export function shared(): number { return 2; }\n");
  return root;
}

describe("graph build", () => {
  it("maps files, symbols, packages and docs with provenance-tagged edges", () => {
    const root = fixture();
    const { graph, outDir } = buildGraph(root);
    expect(graph.protocol).toBe("ctc.graph.v1");
    expect(graph.schemaVersion).toBe(1);
    expect(graph.nodes.some((n) => n.kind === "package" && n.name === "zod")).toBe(true);
    expect(graph.nodes.some((n) => n.kind === "doc" && n.path === "README.md")).toBe(true);
    expect(graph.nodes.some((n) => n.kind === "config" && n.path === "package.json")).toBe(true);
    expect(graph.nodes.some((n) => n.kind === "symbol" && n.name === "helper" && n.exported)).toBe(true);

    const importsFile = graph.edges.find((e) => e.kind === "imports" && e.from === "file:src/app.ts" && e.to === "file:src/util.ts");
    expect(importsFile?.provenance).toBe("INFERRED"); // resolution is inferred
    const importsPkg = graph.edges.find((e) => e.kind === "imports" && e.to === "package:zod");
    expect(importsPkg?.provenance).toBe("EXTRACTED"); // package name is verbatim in source
    const contains = graph.edges.find((e) => e.kind === "contains" && e.to === "symbol:src/util.ts#helper");
    expect(contains?.provenance).toBe("EXTRACTED");
    const calls = graph.edges.find((e) => e.kind === "calls" && e.to === "symbol:src/util.ts#helper");
    expect(calls?.from).toBe("symbol:src/app.ts#App.run");
    expect(calls?.provenance).toBe("INFERRED");
    expect(graph.edges.some((e) => e.kind === "extends" && e.from === "symbol:src/app.ts#App")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "depends-on" && e.to === "package:zod")).toBe(true);

    for (const file of ["graph.json", "graph.html", "GRAPH_REPORT.md", "cache.json"]) {
      expect(fs.existsSync(path.join(outDir, file)), file).toBe(true);
    }
    const html = fs.readFileSync(path.join(outDir, "graph.html"), "utf8");
    expect(html).toContain("VectorCTC graph");
    expect(html).not.toMatch(/(src|href)="https?:\/\//); // self-contained, no external assets
    const report = fs.readFileSync(path.join(outDir, "GRAPH_REPORT.md"), "utf8");
    expect(report).toContain("Hub nodes");
    expect(report).toContain("Suggested questions");
    expect(loadGraph(root)?.stats.edges).toBe(graph.stats.edges);
  });

  it("incremental rebuild does not reparse unchanged files", () => {
    const root = fixture();
    const first = buildGraph(root);
    expect(first.parsed).toBeGreaterThan(0);
    const second = buildGraph(root);
    expect(second.parsed).toBe(0);
    expect(second.cached).toBe(first.parsed);
    fs.writeFileSync(path.join(root, "src/util.ts"),
      "export function helper(x: number): number { return x + 2; }\nexport class Base { greet(): string { return 'hi'; } }\n");
    const third = buildGraph(root);
    expect(third.parsed).toBe(1);
    expect(third.cached).toBe(first.parsed - 1);
  });
});

describe("graph queries", () => {
  it("query, path and explain answer from the graph", () => {
    const root = fixture();
    const { graph } = buildGraph(root);
    const query = queryGraph(graph, "helper");
    expect(query.matches[0]?.node.name).toBe("helper");
    expect(query.matches[0]?.neighbors.some((n) => n.edge.kind === "calls")).toBe(true);

    const pathResult = graphPath(graph, "App", "helper");
    expect(pathResult.found).toBe(true);
    expect(pathResult.hops.length).toBeGreaterThan(1);
    expect(pathResult.hops[pathResult.hops.length - 1]?.node.name).toBe("helper");

    const explained = explainNode(graph, "helper");
    expect(explained.incoming.some((item) => item.edge.kind === "calls")).toBe(true);
    expect(explained.summary).toContain("helper");
  });

  it("ambiguous symbol names are refused with candidates, never guessed", () => {
    const root = fixture();
    const { graph } = buildGraph(root);
    let caught: unknown;
    try {
      explainNode(graph, "shared");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GraphResolveError);
    expect((caught as GraphResolveError).candidates).toEqual(
      expect.arrayContaining(["symbol:src/dup-a.ts#shared", "symbol:src/dup-b.ts#shared"]),
    );
    // Qualified id resolves fine.
    expect(explainNode(graph, "symbol:src/dup-a.ts#shared").node.path).toBe("src/dup-a.ts");
    expect(() => explainNode(graph, "nope-not-here")).toThrow(GraphResolveError);
  });

  it("blast-radius finds transitive dependents and affected tests", () => {
    const root = fixture();
    const { graph } = buildGraph(root);
    const blast = blastRadius(graph, "src/util.ts");
    expect(blast.files).toContain("src/app.ts");
    expect(blast.tests).toContain("src/app.test.ts");
    expect(blast.dependents.some((d) => d.depth >= 2)).toBe(true);
    const summary = blastSummaryForFile(root, "src/util.ts");
    expect(summary?.summary).toContain("Blast radius");
    expect(blastSummaryForFile(root, "src/dup-a.ts")).toBeNull();
  });

  it("diff reports added/removed nodes and architecture drift", () => {
    const root = fixture();
    const before = buildGraph(root).graph;
    fs.mkdirSync(path.join(root, "lib"), { recursive: true });
    fs.writeFileSync(path.join(root, "lib/extra.ts"),
      "import { helper } from '../src/util.js';\nimport leftpad from 'leftpad';\nexport const extra = helper(2) + String(leftpad);\n");
    const after = buildGraph(root, { write: false }).graph;
    const diff = diffGraphs(before, after);
    expect(diff.addedNodes.some((n) => n.path === "lib/extra.ts")).toBe(true);
    expect(diff.drift.newPackages).toContain("leftpad");
    expect(diff.drift.newCrossDirectoryEdges.length).toBeGreaterThan(0);
    expect(diff.drift.summary).toContain("new package");
  });
});

describe("graph tier split", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" }) as string;
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const iat = Math.floor(Date.now() / 1000);
  const proToken = issueLicense({ sub: "dev@example.com", tier: "pro", seats: 1, iat, exp: iat + 86_400 }, privatePem);

  it("Solo is refused Pro graph features with a clear message; Pro is allowed", () => {
    const soloEnv = { VECTORCTC_LICENSE_FILE: path.join(os.tmpdir(), "vctc-no-license.json") };
    expect(requireTier("pro", "Graph blast-radius", { env: soloEnv, publicKeyPem: publicPem }))
      .toContain("requires VectorCTC Pro");
    expect(requireTier("team", "Multi-repo graph aggregation", { env: soloEnv, publicKeyPem: publicPem }))
      .toContain("requires VectorCTC Team");
    const proEnv = { VECTORCTC_LICENSE_KEY: proToken };
    expect(requireTier("pro", "Graph blast-radius", { env: proEnv, publicKeyPem: publicPem })).toBeNull();
    expect(requireTier("team", "Multi-repo graph aggregation", { env: proEnv, publicKeyPem: publicPem }))
      .toContain("requires VectorCTC Team");
  });

  it("multi-repo aggregation prefixes repos and links cross-repo packages", () => {
    const root = fixture();
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "vctc-graph-other-"));
    roots.push(other);
    fs.mkdirSync(path.join(other, "src"), { recursive: true });
    fs.writeFileSync(path.join(other, "package.json"), JSON.stringify({ name: "other-lib", version: "1.0.0" }));
    fs.writeFileSync(path.join(other, "src/index.ts"), "export const other = 1;\n");
    fs.writeFileSync(path.join(root, "src/uses-other.ts"), "import { other } from 'other-lib';\nexport const u = other;\n");
    const { graph } = buildGraph(root, { repos: [other], write: false });
    expect(graph.repos).toHaveLength(2);
    expect(graph.nodes.some((n) => n.repo === path.basename(other))).toBe(true);
    expect(graph.edges.some((e) => e.kind === "depends-on" && e.provenance === "INFERRED")).toBe(true);
  });
});

describe("graph MCP tools", () => {
  it("registers query/path/explain/blast-radius and answers query", async () => {
    const root = fixture();
    buildGraph(root);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer(root, "3.5.0");
    await server.connect(serverTransport);
    const client = new Client({ name: "ctc-graph-test", version: "0.0.0" });
    await client.connect(clientTransport);
    try {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      for (const name of ["ctc_graph_query", "ctc_graph_path", "ctc_graph_explain", "ctc_graph_blast_radius"]) {
        expect(names).toContain(name);
      }
      const result = await client.callTool({ name: "ctc_graph_query", arguments: { question: "helper", projectRoot: root } });
      expect(result.isError).not.toBe(true);
      const text = (result.content as Array<{ type: string; text?: string }>).find((c) => c.type === "text")?.text ?? "";
      expect(JSON.parse(text).matches[0].node.name).toBe("helper");

      const ambiguous = await client.callTool({ name: "ctc_graph_explain", arguments: { symbol: "shared", projectRoot: root } });
      expect(ambiguous.isError).toBe(true);
      const ambText = (ambiguous.content as Array<{ type: string; text?: string }>).find((c) => c.type === "text")?.text ?? "";
      expect(JSON.parse(ambText).candidates).toHaveLength(2);
    } finally {
      await client.close();
    }
  });
});

describe("graph Codex P2 regressions", () => {
  it("resolves Python relative imports and submodule paths", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vctc-graph-py-"));
    roots.push(root);
    fs.mkdirSync(path.join(root, "pkg", "sub"), { recursive: true });
    fs.writeFileSync(path.join(root, "pkg", "__init__.py"), "");
    fs.writeFileSync(path.join(root, "pkg", "util.py"), "def helper():\n    return 1\n");
    fs.writeFileSync(path.join(root, "pkg", "app.py"), "from .util import helper\n\ndef main():\n    return helper()\n");
    fs.writeFileSync(path.join(root, "pkg", "sub", "child.py"), "from ..util import helper\n\ndef run():\n    return helper()\n");
    const { graph } = buildGraph(root, { write: false });
    expect(graph.edges.some((e) => e.kind === "imports" && e.from === "file:pkg/app.py" && e.to === "file:pkg/util.py")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "imports" && e.from === "file:pkg/sub/child.py" && e.to === "file:pkg/util.py")).toBe(true);
    expect(blastRadius(graph, "pkg/util.py").files).toEqual(expect.arrayContaining(["pkg/app.py", "pkg/sub/child.py"]));
  });

  it("does not resolve member calls to an unrelated same-name method", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vctc-graph-member-"));
    roots.push(root);
    fs.writeFileSync(path.join(root, "methods.ts"), [
      "export class A { run(): number { return 1; } }",
      "export class B {",
      "  run(): number { return this.run(); }",
      "  exec(): number { return this.run(); }",
      "  other(x: { run(): number }): number { return x.run(); }",
      "}",
    ].join("\n"));
    const { graph } = buildGraph(root, { write: false });
    expect(graph.edges.some((e) => e.kind === "calls" && e.from === "symbol:methods.ts#B.run" && e.to === "symbol:methods.ts#A.run")).toBe(false);
    expect(graph.edges.some((e) => e.kind === "calls" && e.from === "symbol:methods.ts#B.exec" && e.to === "symbol:methods.ts#B.run")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "calls" && e.from === "symbol:methods.ts#B.other" && e.to === "symbol:methods.ts#A.run")).toBe(false);
  });

  it("disambiguates aggregated repositories with the same basename", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "vctc-graph-dup-"));
    roots.push(base);
    const repoA = path.join(base, "services", "shared");
    const repoB = path.join(base, "libraries", "shared");
    fs.mkdirSync(path.join(repoA, "src"), { recursive: true });
    fs.mkdirSync(path.join(repoB, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoA, "src", "index.ts"), "export const fromService = 1;\n");
    fs.writeFileSync(path.join(repoB, "src", "index.ts"), "export const fromLibrary = 2;\n");
    const { graph } = buildGraph(repoA, { repos: [repoB], write: false });
    expect(graph.repos).toEqual(["services/shared", "libraries/shared"]);
    expect(graph.repoRoots).toEqual([path.resolve(repoA), path.resolve(repoB)]);
    expect(graph.nodes.some((n) => n.id === "services/shared:file:src/index.ts")).toBe(true);
    expect(graph.nodes.some((n) => n.id === "libraries/shared:file:src/index.ts")).toBe(true);
  });

  it("includes test files in blastRadius.tests when reached via dependent symbols", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vctc-graph-tests-"));
    roots.push(root);
    fs.writeFileSync(path.join(root, "util.ts"), "export function helper(): number { return 1; }\n");
    fs.writeFileSync(path.join(root, "util.test.ts"), "import { helper } from './util.js';\nexport function testHelper(): number { return helper(); }\n");
    const { graph } = buildGraph(root, { write: false });
    const blast = blastRadius(graph, "helper");
    expect(blast.files).toContain("util.test.ts");
    expect(blast.tests).toContain("util.test.ts");
  });

  it("handles high-degree graphs linearly without quadratic adjacency copying", () => {
    const nodes = [{ id: "package:common", kind: "package" as const, name: "common", label: "common" }];
    const edges = [];
    for (let i = 0; i < 10_000; i += 1) {
      const id = `file:f${i}.ts`;
      nodes.push({ id, kind: "file" as const, name: `f${i}.ts`, label: `f${i}.ts` });
      edges.push({ from: id, to: "package:common", kind: "imports" as const, provenance: "EXTRACTED" as const });
    }
    const graph = {
      protocol: "ctc.graph.v1" as const,
      schemaVersion: 1,
      generatedAt: "2026-12-21T00:00:00.000Z",
      rootName: "big",
      repos: ["big"],
      nodes,
      edges,
      stats: { files: 10_000, symbols: 0, packages: 1, docs: 0, configs: 0, edges: 10_000, extracted: 10_000, inferred: 0 },
    };
    const start = Date.now();
    const res = queryGraph(graph, "common");
    expect(res.matches[0]?.node.id).toBe("package:common");
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
