import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { blastRadius, ensureGraph, explainNode, graphPath, queryGraph, GraphResolveError } from "../graph/graph.js";
import { requireTier } from "../license/store.js";
import { findProjectRoot } from "../paths.js";

function textResult(payload: unknown, isError = false): CallToolResult {
  return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function resolveFailure(error: unknown): CallToolResult {
  if (error instanceof GraphResolveError) {
    return textResult({ protocol: "ctc.graph.v1", error: error.message, candidates: error.candidates }, true);
  }
  return textResult({ protocol: "ctc.graph.v1", error: error instanceof Error ? error.message : String(error) }, true);
}

/**
 * Graph tools for agents: query the codebase graph instead of grepping.
 * Solo free: query/path/explain. Pro: blast-radius (same split as the CLI).
 */
export function registerGraphTools(server: McpServer, defaultRoot: string): void {
  const rootOf = (projectRoot: string | undefined): string => findProjectRoot(projectRoot ?? defaultRoot);

  server.registerTool(
    "ctc_graph_query",
    {
      title: "Query the codebase graph",
      description:
        "Search the VectorCTC knowledge graph (files, symbols, packages, docs) by symbol or keywords and return matches with their connections. Prefer this over grepping to find where something lives and what it touches. Builds .ctc/graph on first use.",
      inputSchema: {
        question: z.string().describe("Symbol name or keywords, e.g. 'proposeWrite' or 'license verify'."),
        limit: z.number().int().min(1).max(50).optional().describe("Maximum matches. Default 10."),
        projectRoot: z.string().optional().describe("Project root. Defaults to the server working directory."),
      },
    },
    async ({ question, limit, projectRoot }) => {
      try {
        return textResult(queryGraph(ensureGraph(rootOf(projectRoot)), question, limit ?? 10));
      } catch (error) {
        return resolveFailure(error);
      }
    },
  );

  server.registerTool(
    "ctc_graph_path",
    {
      title: "Path between two graph nodes",
      description: "Shortest connection path between two symbols/files in the codebase graph. Ambiguous names are refused with a candidate list — retry with a qualified id.",
      inputSchema: {
        from: z.string().describe("Start symbol name, qualified id, or file path."),
        to: z.string().describe("End symbol name, qualified id, or file path."),
        projectRoot: z.string().optional(),
      },
    },
    async ({ from, to, projectRoot }) => {
      try {
        return textResult(graphPath(ensureGraph(rootOf(projectRoot)), from, to));
      } catch (error) {
        return resolveFailure(error);
      }
    },
  );

  server.registerTool(
    "ctc_graph_explain",
    {
      title: "Explain a graph node",
      description: "Explain one symbol/file: outgoing and incoming graph edges with EXTRACTED/INFERRED provenance. Ambiguous names are refused with candidates.",
      inputSchema: {
        symbol: z.string().describe("Symbol name, qualified id, or file path."),
        projectRoot: z.string().optional(),
      },
    },
    async ({ symbol, projectRoot }) => {
      try {
        return textResult(explainNode(ensureGraph(rootOf(projectRoot)), symbol));
      } catch (error) {
        return resolveFailure(error);
      }
    },
  );

  server.registerTool(
    "ctc_graph_blast_radius",
    {
      title: "Blast radius of a change (Pro)",
      description:
        "Pro feature: transitive dependents of a file/symbol — what breaks if it changes, including affected test files. Requires a VectorCTC Pro/Team license; without one it returns the upgrade message and the free graph tools keep working.",
      inputSchema: {
        target: z.string().describe("File path or symbol name."),
        depth: z.number().int().min(1).max(12).optional().describe("Maximum dependency depth. Default 6."),
        projectRoot: z.string().optional(),
      },
    },
    async ({ target, depth, projectRoot }) => {
      const problem = requireTier("pro", "Graph blast-radius");
      if (problem) return textResult({ protocol: "ctc.graph.v1", error: problem }, true);
      try {
        return textResult(blastRadius(ensureGraph(rootOf(projectRoot)), target, depth ?? 6));
      } catch (error) {
        return resolveFailure(error);
      }
    },
  );
}
