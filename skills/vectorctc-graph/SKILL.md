---
name: vectorctc-graph
description: Build and query a local VectorCTC codebase knowledge graph, distinguish extracted and inferred relationships, and assess change impact before proposing a gated edit.
---

# VectorCTC knowledge graph

Use this skill with verified VectorCTC 3.5.1 or a compatible newer release that advertises the graph tools. Confirm the authorized repository root and inspect its instructions. Build or refresh the local graph with `ctc graph build` before relying on relationship answers. The graph lives in `.ctc/graph/`; treat it as private derived repository data.

Query symbols and relationships using `ctc graph query <question>`, `ctc graph explain <symbol>` and `ctc graph path <from> <to>`. On a connected MCP server, discover `ctc_graph_query` (argument `question`), `ctc_graph_explain` and `ctc_graph_path` before calling them. Resolve an ambiguous symbol with its qualified ID, not a guess. Distinguish EXTRACTED from INFERRED relationships and verify consequential claims against source.

The free graph includes local indexing, query, explain, path, HTML view, report and hold counts. Full blast radius, graph diff and architecture drift require Pro; multi-repo aggregation requires Team. Check the available entitlement rather than bypassing access controls. Before proposing an edit, use impact evidence when available, then submit through the configured write gate. Graph advice is never approval to write. Keep source, graph artifacts, and audit evidence local unless the owner explicitly authorizes scoped sharing.

Do not transmit graph contents to an unauthenticated external service or invent a cross-product federation endpoint. A legacy 3.0 Runway Gate profile may have different MCP tools. Inspect schemas and preserve the established enforcement workflow when migrating.
