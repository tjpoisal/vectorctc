# VectorCTC graph (3.5)

A deterministic, local knowledge graph of your project — built so you and
your coding agent can query the codebase instead of grepping it, and so the
gate can say what a held write would have affected. No LLM, no network,
nothing leaves the machine. TypeScript/JavaScript is parsed with the
TypeScript compiler AST; Python and Go use the same tree-sitter outlines as
the gate.

## Build

```bash
ctc graph build            # maps the project into .ctc/graph/
ctc graph build ./my-app   # or a specific directory
```

Outputs in `.ctc/graph/` (local runtime state; `ctc init` gitignores it):

| File | What |
|---|---|
| `graph.json` | The full graph, schema-versioned (`protocol: ctc.graph.v1`, `schemaVersion: 1`). Query it anytime; import/export friendly. |
| `graph.html` | Self-contained clickable/searchable view. No external assets; open it in any browser. |
| `GRAPH_REPORT.md` | Hub nodes, directory clusters, surprising cross-area connections, suggested questions. |
| `cache.json` | Incremental-build cache. Unchanged files are not reparsed. |

Nodes: files, symbols (functions, classes, methods, interfaces, types,
exports, doc headings), packages, docs, configs. Edges: `contains`,
`imports`, `calls`, `references`, `extends`, `implements`, `depends-on`.

Every edge is tagged with provenance:

- **EXTRACTED** — stated verbatim in the source (a package name in an
  import, a file containing a symbol, a doc linking a file).
- **INFERRED** — resolved by VectorCTC (which file an import lands on,
  which symbol a call targets). Ambiguous names are never guessed.

## Query (Solo, free)

```bash
ctc graph query "proposeWrite"        # search by symbol or keywords
ctc graph query license verify        # multi-word search
ctc graph explain helper              # incoming + outgoing edges
ctc graph path App helper             # shortest connection path
ctc graph query helper --json         # machine-readable everywhere
```

Ambiguous symbol names are refused with a candidate list — retry with a
qualified id like `symbol:src/util.ts#helper`.

Agents get the same surface over MCP: `ctc_graph_query`, `ctc_graph_path`,
`ctc_graph_explain` — query the graph instead of grepping.

## Pro: blast radius, diff, drift

```bash
ctc graph blast-radius src/util.ts    # what breaks if this changes
ctc graph diff                        # stored graph vs working tree
ctc graph diff base.json head.json    # or two saved builds
ctc graph drift                       # architecture-drift report
```

- **Blast radius**: transitive dependents with depth, affected files and
  test files. Also over MCP as `ctc_graph_blast_radius`.
- **Graph diff**: nodes/edges added and removed between two builds.
- **Architecture drift**: new packages, new cross-directory edges, and
  fast-growing hub nodes since the stored baseline.

When a graph has been built, a gate hold (WAVE OFF) also names the held
file's blast-radius counts, so the agent knows the stakes before retrying.
The counts are free; the full report is Pro.

## Team: multi-repo

```bash
ctc graph build --repo ./api --repo ./web --repo ./shared
```

Aggregates several repos into one graph (nodes carry their repo), with
cross-repo edges where one repo depends on another's package.

## Tier split

| Tier | Graph features |
|---|---|
| Solo (free) | build, query, path, explain, graph.html, GRAPH_REPORT.md, MCP query tools, hold blast counts |
| Pro | blast-radius (CLI + MCP), graph diff, architecture-drift |
| Team | Everything in Pro, plus multi-repo aggregation |

See `docs/monetization.md` for licensing. A missing/expired key degrades to
Solo with a clear message; the gate and free graph tools never block.
