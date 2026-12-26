import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";

import {
  blastRadius, buildGraph, diffGraphs, ensureGraph, explainNode, graphPath, loadGraph,
  queryGraph, GraphResolveError, type CodeGraph,
} from "../graph/graph.js";
import { requireTier } from "../license/store.js";
import type { CliHelpers } from "./v04.js";

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/**
 * `ctc graph` (3.5). Solo free: build, query, path, explain, report/html.
 * Pro: blast-radius, diff, drift. Team: multi-repo aggregation.
 * See docs/graph.md and docs/monetization.md.
 */
export function registerGraphCommands(program: Command, helpers: CliHelpers): void {
  const graph = program
    .command("graph")
    .description("Codebase knowledge graph: build/query/path/explain free (Solo); blast-radius/diff/drift are Pro; multi-repo is Team.");

  const failResolve = (error: unknown): void => {
    if (error instanceof GraphResolveError) {
      helpers.fail(error.candidates.length > 0 ? `${error.message}\n${error.candidates.map((c) => `  ${c}`).join("\n")}` : error.message);
    } else {
      helpers.fail(error instanceof Error ? error.message : String(error));
    }
  };

  graph
    .command("build")
    .description("Map the project into .ctc/graph/ (graph.json, graph.html, GRAPH_REPORT.md). Incremental: unchanged files are not reparsed.")
    .argument("[path]", "Project directory (default: project root)")
    .option("--repo <path...>", "Aggregate multiple repos into one graph (Team)")
    .option("--json", "Print JSON summary")
    .action(function (this: Command, target: string | undefined, opts: { repo?: string[]; json?: boolean }) {
      const repos = (opts.repo ?? []).map((item) => path.resolve(item));
      if (repos.length > 1) {
        const problem = requireTier("team", "Multi-repo graph aggregation");
        if (problem) { helpers.fail(problem); return; }
      }
      const root = repos[0] ?? (target ? path.resolve(target) : helpers.root(this));
      if (!fs.existsSync(root)) { helpers.fail(`Directory does not exist: ${root}`); return; }
      const result = buildGraph(root, { repos: repos.slice(1) });
      const summary = {
        protocol: result.graph.protocol,
        root,
        repos: result.graph.repos,
        outDir: result.outDir,
        stats: result.graph.stats,
        parsed: result.parsed,
        cached: result.cached,
      };
      if (opts.json) helpers.out(json(summary));
      else {
        helpers.out(
          `Graph built: ${result.graph.stats.files} files, ${result.graph.stats.symbols} symbols, ${result.graph.stats.packages} packages, ${result.graph.stats.edges} edges ` +
          `(${result.graph.stats.extracted} EXTRACTED, ${result.graph.stats.inferred} INFERRED). Parsed ${result.parsed}, cached ${result.cached}.\n` +
          `Wrote ${path.join(result.outDir, "graph.json")}, graph.html, GRAPH_REPORT.md\n` +
          `Query it: ctc graph query "<symbol>" · ctc graph explain <symbol> · ctc graph path <a> <b>\n`,
        );
      }
    });

  graph
    .command("query")
    .description("Search the graph by symbol or question instead of grepping. Builds the graph first if needed.")
    .argument("<question...>", "Symbol name or words to search for")
    .option("--json", "Print JSON")
    .action(function (this: Command, words: string[], opts: { json?: boolean }) {
      const root = helpers.root(this);
      const result = queryGraph(ensureGraph(root), words.join(" "));
      if (opts.json) { helpers.out(json(result)); return; }
      if (result.matches.length === 0) { helpers.out(`No matches for "${result.query}". Try ctc graph build, then a symbol name.\n`); return; }
      const lines: string[] = [];
      for (const match of result.matches) {
        lines.push(`${match.node.label} [${match.node.kind}] score=${match.score}`);
        for (const neighbor of match.neighbors.slice(0, 6)) {
          const arrow = neighbor.edge.from === match.node.id ? "->" : "<-";
          lines.push(`  ${arrow} ${neighbor.edge.kind} ${neighbor.node?.label ?? neighbor.edge.to} (${neighbor.edge.provenance})`);
        }
      }
      helpers.out(`${lines.join("\n")}\n`);
    });

  graph
    .command("path")
    .description("Shortest connection path between two symbols/files in the graph.")
    .argument("<a>", "Start symbol or file")
    .argument("<b>", "End symbol or file")
    .option("--json", "Print JSON")
    .action(function (this: Command, a: string, b: string, opts: { json?: boolean }) {
      try {
        const result = graphPath(ensureGraph(helpers.root(this)), a, b);
        if (opts.json) { helpers.out(json(result)); return; }
        if (!result.found) { helpers.out(`No path between ${result.from.label} and ${result.to.label}.\n`); return; }
        helpers.out(`${result.hops.map((hop, i) => (i === 0 ? hop.node.label : `--${hop.via?.kind}--> ${hop.node.label}`)).join(" ")}\n`);
      } catch (error) {
        failResolve(error);
      }
    });

  graph
    .command("explain")
    .description("Explain one symbol/file: what it connects to and what connects to it.")
    .argument("<symbol>", "Symbol name, qualified id, or file path")
    .option("--json", "Print JSON")
    .action(function (this: Command, symbol: string, opts: { json?: boolean }) {
      try {
        const result = explainNode(ensureGraph(helpers.root(this)), symbol);
        if (opts.json) { helpers.out(json(result)); return; }
        const lines = [result.summary, "Outgoing:"];
        for (const item of result.outgoing.slice(0, 30)) lines.push(`  -> ${item.edge.kind} ${item.node?.label ?? item.edge.to} (${item.edge.provenance})`);
        lines.push("Incoming:");
        for (const item of result.incoming.slice(0, 30)) lines.push(`  <- ${item.edge.kind} ${item.node?.label ?? item.edge.from} (${item.edge.provenance})`);
        helpers.out(`${lines.join("\n")}\n`);
      } catch (error) {
        failResolve(error);
      }
    });

  graph
    .command("blast-radius")
    .description("Pro: what breaks if this file/symbol changes — transitive dependents, files and tests.")
    .argument("<target>", "File path or symbol name")
    .option("--depth <n>", "Maximum dependency depth", "6")
    .option("--json", "Print JSON")
    .action(function (this: Command, target: string, opts: { depth?: string; json?: boolean }) {
      const problem = requireTier("pro", "Graph blast-radius");
      if (problem) { helpers.fail(problem); return; }
      try {
        const depth = Number.parseInt(opts.depth ?? "6", 10);
        const result = blastRadius(ensureGraph(helpers.root(this)), target, Number.isFinite(depth) && depth > 0 ? depth : 6);
        if (opts.json) { helpers.out(json(result)); return; }
        const lines = [result.summary];
        for (const dep of result.dependents.slice(0, 60)) lines.push(`  depth ${dep.depth} ${dep.node.label} (via ${dep.via})`);
        if (result.tests.length > 0) lines.push(`Tests affected: ${result.tests.join(", ")}`);
        helpers.out(`${lines.join("\n")}\n`);
      } catch (error) {
        failResolve(error);
      }
    });

  const loadGraphFile = (file: string): CodeGraph => {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(file), "utf8")) as CodeGraph;
    if (parsed.protocol !== "ctc.graph.v1") throw new Error(`${file} is not a VectorCTC graph.json (protocol ctc.graph.v1).`);
    return parsed;
  };

  const rebuildForBaseline = (baseline: CodeGraph, fallbackRoot: string): CodeGraph => {
    if (baseline.repoRoots && baseline.repoRoots.length > 0) {
      return buildGraph(baseline.repoRoots[0] as string, {
        repos: baseline.repoRoots.slice(1),
        write: false,
      }).graph;
    }
    if (baseline.repos.length > 1) {
      throw new Error(
        "Baseline graph aggregates multiple repositories without saved repoRoots. " +
        "Rebuild it with `ctc graph build --repo ...`, or pass two explicit graph.json files to `ctc graph diff`.",
      );
    }
    return buildGraph(fallbackRoot, { write: false }).graph;
  };

  graph
    .command("diff")
    .description("Pro: diff two graph.json builds (default: stored graph vs a fresh build of the working tree).")
    .argument("[base]", "Base graph.json (default: .ctc/graph/graph.json)")
    .argument("[head]", "Head graph.json (default: fresh build, not written)")
    .option("--json", "Print JSON")
    .action(function (this: Command, base: string | undefined, head: string | undefined, opts: { json?: boolean }) {
      const problem = requireTier("pro", "Graph diff");
      if (problem) { helpers.fail(problem); return; }
      const root = helpers.root(this);
      try {
        const before = base ? loadGraphFile(base) : loadGraph(root);
        if (!before) { helpers.fail("No stored graph yet. Run ctc graph build first, or pass two graph.json files."); return; }
        const after = head ? loadGraphFile(head) : rebuildForBaseline(before, root);
        const result = diffGraphs(before, after);
        if (opts.json) { helpers.out(json(result)); return; }
        const lines = [result.drift.summary, "Added nodes:"];
        for (const node of result.addedNodes.slice(0, 40)) lines.push(`  + ${node.label} [${node.kind}]`);
        lines.push("Removed nodes:");
        for (const node of result.removedNodes.slice(0, 40)) lines.push(`  - ${node.label} [${node.kind}]`);
        lines.push("Architecture drift:");
        for (const name of result.drift.newPackages) lines.push(`  new package: ${name}`);
        for (const edge of result.drift.newCrossDirectoryEdges.slice(0, 20)) lines.push(`  new cross-directory ${edge.kind}: ${edge.from} -> ${edge.to}`);
        for (const hub of result.drift.godNodeGrowth) lines.push(`  hub growth: ${hub.id} ${hub.before} -> ${hub.after} connections`);
        helpers.out(`${lines.join("\n")}\n`);
      } catch (error) {
        failResolve(error);
      }
    });

  graph
    .command("drift")
    .description("Pro: architecture-drift report — stored graph vs the working tree (new packages, cross-directory edges, hub growth).")
    .option("--json", "Print JSON")
    .action(function (this: Command, opts: { json?: boolean }) {
      const problem = requireTier("pro", "Graph architecture-drift report");
      if (problem) { helpers.fail(problem); return; }
      const root = helpers.root(this);
      try {
        const before = loadGraph(root);
        if (!before) { helpers.fail("No stored graph yet. Run ctc graph build to set the baseline."); return; }
        const result = diffGraphs(before, rebuildForBaseline(before, root));
        if (opts.json) { helpers.out(json({ protocol: result.protocol, drift: result.drift })); return; }
        const lines = [`Architecture drift since ${before.generatedAt}:`, result.drift.summary];
        for (const name of result.drift.newPackages) lines.push(`  new package: ${name}`);
        for (const edge of result.drift.newCrossDirectoryEdges.slice(0, 20)) lines.push(`  new cross-directory ${edge.kind}: ${edge.from} -> ${edge.to}`);
        for (const hub of result.drift.godNodeGrowth) lines.push(`  hub growth: ${hub.id} ${hub.before} -> ${hub.after} connections`);
        helpers.out(`${lines.join("\n")}\n`);
      } catch (error) {
        failResolve(error);
      }
    });
}
