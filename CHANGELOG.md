# 3.5.1

- Add the purchase-to-license billing Worker and self-service cancellation.
- Rotate the issuer public key for the replacement signing pair; retain verification of the previous public key for existing licenses. Private keys are never included in releases.
- Support explicit per-session Managed Payments configuration and paid-period license expiry.

## Unreleased

### Fixed
- `ctc check <file>` (and the REST/apply re-check of a file on disk) now audits
  the existing file whole instead of diffing it against itself, so findings
  already in the file (eval, duplicates, naming) are reported with the same
  verdict the MCP gate gives the same content as a proposal. Proposed content
  (`--content-from stdin`, MCP `ctc_propose_write`) keeps the diff-aware
  baseline, so only new or worsened findings block an edit.
- Installed-bin regression coverage: install smoke now runs `init` through
  the `node_modules/.bin/ctc` symlink and asserts the starter config is
  written (the published 3.0.0 bin silently no-opped through the symlink).

### Changed
- **Behavior change:** `rules.naming.enabled` and `rules.phantom.enabled`
  now default to `true` (headline rules on out of the box; the phantom gate
  check was already on). Configs that explicitly set either to `false` are
  unchanged. New `ctc init` starter configs show both enabled.

## 3.5.0 — 2026-12-21

### Added
- Codebase knowledge graph (`ctc graph`): deterministic local map of files,
  symbols, packages, docs and configs with EXTRACTED/INFERRED provenance on
  every edge. `ctc graph build` writes `.ctc/graph/` (`graph.json`
  schema-versioned, self-contained `graph.html`, `GRAPH_REPORT.md`) with an
  incremental hash cache. Solo free: build, `query`, `path`, `explain`, plus
  MCP tools `ctc_graph_query|path|explain` so agents query instead of
  grepping. Ambiguous symbol names are refused with candidates.
- Pro graph features: `ctc graph blast-radius` (transitive dependents,
  affected files/tests; also `ctc_graph_blast_radius` MCP), `ctc graph diff`
  and `ctc graph drift` (new packages, cross-directory edges, hub growth).
  Team: multi-repo graph aggregation (`--repo a --repo b`).
- Gate holds include graph blast-radius counts for the held file when a
  graph has been built. Additive context; decisions unchanged.
- Release workflow version gate generalized to any stable semver.

## 3.1.0 — 2026-12-21

### Added
- Pro/Team licensing: Ed25519-signed offline license keys (`ctc license
  activate|status|deactivate`, `VECTORCTC_LICENSE_KEY` for CI). The free
  Solo core is unchanged and never gated; missing/expired keys degrade to
  Solo with a clear message.
- `ctc pro insights`: trend analytics over the findings log (by
  day/agent/rule, hold-rate trend, text/JSON/CSV). Pro = single repo,
  Team = multi-repo aggregation. `ctc pro checkout` prints buy links.
- Stripe issuer (`src/billing/stripe-issuer.ts`): fetch-style webhook +
  success-page handler that verifies Stripe signatures and issues license
  keys on paid checkout/renewals, plus a Checkout-session helper. Secrets
  come from the environment only. See `docs/monetization.md`.

# 3.0.0

Adds project intelligence, OpenCode adapters, bounded autopilot, per-attempt verification evidence and exclusive creation of exported bundles. Preserves the 2.0 staged write and audit functionality.

# Changelog

## 2.0.0-rc.2 — release candidate (unpublished)

Honor configured locks in both write APIs, protect Git control paths, reject malformed hook inputs, resolve nested client paths, preserve exact file permissions, and distinguish committed-but-unverified writes. Improve editor cancellation, configuration scope and unavailable-check diagnostics. Expand installed-package smoke coverage. Bind landed evidence from both write APIs into the existing local hash chain and optional HMAC, with integration coverage for real writes and absent evidence on checks/denials. Logging remains best effort; no public-key attestation or durable anchoring is claimed.

## 2.0.0-rc.1 — release candidate (unpublished)

Distribution documentation now pins prerelease install commands, includes candidate boundaries in the tarball, builds before packing, and defaults publication to `next`. No stable release or universal native-tool enforcement is claimed.

Single-file staged commits with stale-write protection and SHA-256 evidence; repaired path isolation; preserved native agent hooks and denials; fail-closed notebook routing; VS Code trust, packaging and extension-host smoke checks; installed-package CLI and MCP smoke checks. Existing APIs and Apache-2.0 retained. See [candidate readiness and limitations](docs/v2-readiness.md).

All notable changes to VectorCTC. Dates are America/New_York. Earlier 0.x versions are internal milestones.

## 0.5.0 — 2026-11-26

### Added
- `ctc try [--commits 50] [--timeout 60]` (also `npx vectorctc try` once published): zero-setup trial that replays the
  last N commits through the gate in a throwaway `git clone --shared` under the OS temp dir and prints what it would
  have held, by rule. It infers a config in the clone when the repo has none, never writes to the user's repo, and
  stops at the time limit.
- Replay ("why it held"): every held or observed write stores `.ctc/replays/<id>.json` (diff, rules, explanations,
  suggested fixes; newest 200; diff withheld when a secret was found; `CTC_REPLAY=off`). `ctc replay [id|--last|--list]`,
  a dashboard page at `/replay/<repo>/<id>`, and the MCP tool `ctc_replay`. Findings-log records link to it (`replay`).
- Agent report card: the MCP server records the client's `clientInfo` (name, version) in each findings-log record
  (`client`); `CTC_AGENT` and `CTC_MODEL` cover other surfaces. `ctc report-card [--json]` and a dashboard section show
  decisions, hold rate, top rules and median attempts to clear by agent and model.
- `ctc suggest-rules [--accept <id>]`: deterministic policy suggestions (graduate observe-mode codes, lock a rule in the
  directory where its holds concentrate, forbid a repeatedly attempted module); `--accept` writes `.ctc/policy.json`.
- `ctc badge`: "gated by VectorCTC · hold rate X%" SVG and shields.io endpoint JSON from local data, plus a README snippet.
- `ctc init` adds `replays/` to `.ctc/.gitignore`.

### Changed
- License: Apache License 2.0 (was MIT, never published under it). `NOTICE` added.

## Unreleased (launch-ready, folded into 0.5.0)

### Security
- Behaviour sandbox: closed a `vm` escape (`this.constructor.constructor("return process")()` and host objects passed
  into the context) that let code under test reach the host `process`, `process.getBuiltinModule`, `fetch` and network
  sockets. The context now gets no host objects (`vm.constants.DONT_CONTEXTIFY` or a null-prototype sandbox), and the
  child strips `fetch`, `require`, `getBuiltinModule`, bindings and `dlopen` before running anything.
- Behaviour sandbox now uses `--experimental-permission` on Node versions that do not accept `--permission`
  (Node 20, early 22), instead of silently skipping the check.
- Dependencies: zod 4, minimatch 11, ts-morph 28, vitest 4. `npm audit` goes from 7 findings (1 high, 2 critical) to 0.

### Privacy
- The optional semantic review step no longer turns itself on just because `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`
  happens to be in the environment. It needs `CTC_SEMANTIC_API_KEY` / `CTC_SEMANTIC_API_KEY_FILE`, or `CTC_SEMANTIC=on`.

### Fixed (found in the launch audit)
- **The installed CLI did nothing.** The entry-point guard compared the symlinked bin path (`node_modules/.bin/ctc`)
  with the real file, so `npx vectorctc …` and any npm install exited silently. Now compares real paths.
- **Agent MCP configs did not start the server.** `ctc init --agent …` wrote the CLI command without `serve`, so every
  agent launched the help text and the MCP connection failed. All MCP config writers now append `serve`.
- Git installs (the pre-commit hook, `github:` dependencies) got no `dist/`; `prepare` now builds, installing
  devDependencies locally when npm's global git-dependency install leaves them out.
- Git hooks held every commit touching files outside the milestone's `allowedPaths` (package.json, README, configs).
  Scope holds at commit time are now opt-in (`ctc git-guard <kind> --scope`), matching `ctc ci`.
- `ctc init` writes `.ctc/.gitignore` for runtime logs, so the pre-commit hook no longer modifies tracked files.
- Git hooks no longer print `fatal: invalid object name 'HEAD'` on a repository's first commit.

### Packaging
- Package renamed to `vectorctc` (bins `ctc` and `vectorctc`); MCP server id stays `code-traffic-control` so existing
  agent configs keep working.
- `npx vectorctc init` writes `npx -y vectorctc@<version>` into agent configs instead of the temporary npx cache path.
  `CTC_COMMAND` overrides the command.
- `files` excludes source maps; `prepare` builds; `prepublishOnly` runs lint, typecheck, build and tests.
- LICENSE (MIT draft, replaced by Apache 2.0 in 0.5.0), THIRD_PARTY_NOTICES.md, SECURITY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md, issue and PR templates.
- CI workflow (Node 20/22/24, lint, typecheck, build, tests, pack smoke test, `npm audit`), manual release workflow
  with npm provenance. ESLint added.

## 0.4.0 — 2026-11-24
- Behavioural layer: differential testing of modified functions (`BEHAVIOR_CHANGED`), behavioural-equivalence
  duplicates (`DUPLICATE_BEHAVIOR`), required-arity growth on exports (`SIGNATURE_BREAK`), in a sandboxed child.
- Explainable holds (`ctc.explain.v1`) with fix patches, `ctc fix` / `ctc_apply_fix`, fix ledger.
- Agent rule files (AGENTS.md, CLAUDE.md, `.cursorrules`, Cursor rules, Copilot instructions) compiled to rules;
  layered policy-as-code with enforce / observe / off.
- Security checks: secrets, SAST with CWE ids, dependency advisories (offline OSV seed, `ctc advisories sync`).
- `ctc ci` + GitHub Action, pre-commit hook, gated `ctc init --agent cursor|claude|copilot`.
- Python and Go via web-tree-sitter; cross-repo impact; ticket intent; UI wireframe contracts (`ctc wireframe`).
- Local dashboard; hash-chained findings / audit log.
- Preview only: VS Code extension scaffold (`integrations/vscode`, not published) and OIDC actor verification (stub).

## 0.3.0 — 2026-11-23
- Optional bring-your-own-key semantic review step with a deterministic evidence filter.
- Export-scope and edit-scope checks; faster warm checks in long-lived `ctc serve`.

## 0.2.0 — 2026-11-23
- Benchmark-driven fixes to duplicate, phantom-symbol, dead-code and scope rules.

## 0.1.0 — 2026-11-16
- Runway Gate: milestone scope, locks, banned imports, naming, boundaries, duplicates, phantom symbols, dead code.
- MCP server (stdio + Streamable HTTP), CLI, REST API, git hooks, watch-and-revert, agent config writers.
