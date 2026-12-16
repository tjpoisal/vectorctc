# VectorCTC 2.0 release candidate

Candidate: `2.0.0-rc.2`. License: Apache-2.0. Existing CLI commands, MCP tool names and v1 protocol identifiers remain; successful write payloads add optional `evidence`.

## Run the candidate locally

From the reviewed candidate checkout, run `npm ci`, `npm run check`, and `npm run smoke:install`. `npm pack` creates an installable tarball; install that exact tarball into the target project, then use `npx --no-install -- vectorctc --help`. No npm or Marketplace publication is required to run it.

For VS Code, run `npm ci --prefix integrations/vscode`, `npm run package --prefix integrations/vscode`, then install the generated VSIX. Set `vectorctc.command` to `["node", "/absolute/path/to/vectorctc/dist/index.js"]` when using a source checkout. `npm run smoke:vscode` runs an isolated extension host; Linux needs a display (`xvfb-run -a`).

## Focused scope

- Claude and Cursor installers preserve existing hooks and denials, reject malformed JSON, and remain idempotent. Claude NotebookEdit fails closed and directs callers to CTC. Hooks reject unsafe paths before reading edit inputs and anchor to the configured project cwd.
- Both legacy proposal writes and flight-plan writes stage content alongside the target, fsync the stage, verify its bytes, check for stale content, rename it, and verify the landed bytes. Executable permissions are retained; replacing a hardlink target does not overwrite its aliases. A per-target exclusive lock serializes cooperating CTC writers.
- Successful writes carry transaction ID, before/after SHA-256, byte count and verification status. This verifies content at commit time. Both write paths also include landed evidence in the best-effort local audit chain, authenticated with HMAC when `CTC_AUDIT_HMAC_KEY` is configured. The plan fingerprint is not a complete effective-policy digest; no public-key attestation, durable external anchoring or correctness proof is provided.
- VS Code requires a trusted local workspace, validates command arguments, caps output and runtime, discards stale results, and gates quick fixes before applying. Its default command refuses implicit package downloads.
- CI checks Node 20/22/24 on Linux and Node 22 on macOS, clean installation of both aliases, MCP discovery and a gated write. A separate Linux job packages the VSIX and tests the real editor host.

## Boundaries and release gates

Transactions are single-file, not atomic multi-file changes. Config installation is not an atomic multi-file transaction. A crash may leave a lock or stage; inspect the target and ensure no writer is running before removing a stale lock. Directory creation can remain after a failed write. Directory metadata is not fsynced, so this is not a power-loss durability guarantee. Radar/telemetry updates are outside the content transaction.

Filesystem checks are preflight checks, not a race-free OS sandbox against external processes. Shell/terminal writes bypass native edit hooks. Cursor project configuration cannot remove built-in tools; Copilot enforcement applies to the generated custom agent, while its default agent receives instructions only. Configure git hooks and required CI as additional checks. Unit/host tests do not prove live Claude, Cursor or Copilot client enforcement.

Before a stable release: require successful CI on the exact reviewed head, inspect the candidate tarball and VSIX, verify live agent integrations on supported client versions, confirm Marketplace publisher ownership and npm provenance, and explicitly authorize publication. This PR does not publish, merge, or change production.

See [rc.2 enforcement changes, self-use evidence and remaining gates](v2-enforced-upgrade.md).
Before a stable release: require successful CI on the exact reviewed head, inspect the candidate tarball and VSIX, verify live agent integrations on supported client versions, confirm Marketplace publisher ownership and npm provenance, and explicitly authorize publication. Publication status and operator procedure are recorded in [release documentation](release.md).

See [rc.2 enforcement changes and remaining gates](v2-enforced-upgrade.md) and [integration qualification](integration-status.md).
