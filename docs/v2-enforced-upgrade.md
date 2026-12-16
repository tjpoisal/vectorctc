# VectorCTC 2.0.0-rc.2: enforced readiness

This candidate follows the merged 2.0.0-rc.1 release candidate. Existing CLI aliases, MCP tools, v1 protocols and Apache-2.0 remain. It is not a stable npm or Marketplace publication.

## Behavioral changes

- Native hooks deny empty/malformed envelopes and malformed active flight plans. Relative edits are resolved against the client working directory, including nested directories. Explicit read tools remain allowed.
- Flight-plan writes now honor configured file locks, matching the legacy write path. Both paths protect CTC configuration and Git metadata, including the `.git` file used by worktrees. A broad flight plan cannot override those locks.
- Staging uses private permissions while writing, preserves exact existing permissions independent of umask, and compares the target's actual bytes before commit. Lossy non-text snapshots cannot authorize replacement. Invalid UTF-8 content is rejected before commit.
- A post-commit verification failure returns `cleared: false`, `written: true`, no verified evidence and `COMMIT_UNVERIFIED`. Inspect the target before retrying. A successful content verification with failed cleanup carries `evidence.cleanupWarnings`; cleanup errors do not falsely claim that the source was untouched.
- VS Code scopes commands to each document, cancels stale or disposed requests and escalates subprocess termination. Missing commands, invalid payloads and failed checks produce a visible `CTC_UNAVAILABLE` warning. Such a warning is never proof that the buffer passed. Quick fixes recheck buffer version, trust and disposal before application.
- Clean installation smoke tests exercise both aliases, MCP discovery, allowed writes, literal patches, reads, denied writes and before/after hashes against actual file bytes.

## Self-enforcement evidence and limitations

Implementation proposals were prepared outside the checkout and submitted through an independently installed rc.1 MCP server. The guard executable was outside the development worktree. A structured blueprint and active task plans restricted writable files. Configuration and plan initialization, dependency installation, build outputs, test fixtures, Git operations and packaging were bootstrap/operational actions, not mediated source writes.

The guard held proposed edits that introduced new complexity/length findings. Hook handling was split into smaller functions; an existing CLI handler was changed without growing its legacy long function. No gate was disabled, threshold raised or circuit breaker reset to accept those edits.

The stricter DONE gate also flags pre-existing whole-file debt in CLI/installer functions and test callbacks. Affected task statuses remain BLOCKED; passing regression tests do not silently override that status. This is distinct from the diff-aware proposal gate, which accepted the implementation changes.

Self-use exposed an rc.1 limitation: flight-plan writes did not honor `ctc.config.json` file locks. Manifest version updates were explicitly in the release task's file scope, but the older guard did not enforce its default lockfile pattern. Rc.2 repairs that API inconsistency. The independent guard was not silently patched or replaced during implementation. Explicit task file scopes provided an additional boundary; this is not a claim of universal self-enforcement.

A bounded Claude Code 2.1.202 native-tool test was attempted using the existing signed-in Pro account, an isolated project, only the Write tool and a hook recording allow/deny results. It timed out before any hook call or source write. This is inconclusive, not a live-client pass. Cursor/Copilot live-client enforcement is still unverified.
A bounded Claude Code 2.1.202 native-tool test was attempted using the existing signed-in Pro account, an isolated project, only the Write tool and a hook recording allow/deny results. It timed out before any hook call or source write. This earlier timeout was inconclusive. The integrated-candidate retry returned API 401 (invalid OAuth access token) before a hook call or write despite the saved-login status. Reauthentication is required; no live-client pass is claimed. Cursor/Copilot live-client enforcement is still unverified.

## Install and roll back

Run `npm ci` and `npm run check`, then `npm run smoke:install`. `npm pack` creates the core tarball. Install that exact local tarball in a project and run `npx --no-install -- vectorctc --version`. Configure clients from the CLI's help. Retain the prior verified tarball and generated configuration backups; rollback means reinstalling that tarball and restoring reviewed configuration, never deleting customer source.

For VS Code, run `npm ci --prefix integrations/vscode`, `npm run package --prefix integrations/vscode`, and install the generated VSIX using “Install from VSIX.” Configure a local CLI command. `npm run smoke:vscode` exercises the editor host; Linux needs a display. To roll back, install the previous verified VSIX and restore its compatible CLI.

## Remaining release gates

Require CI on the exact final head and real-client validation for every advertised enforcement mode. npm account authentication currently fails; public registry lookup finds no package under `vectorctc`. VS Code publisher ownership is not verified and the Marketplace extension URL returns 404. These are publication blockers, not permission to publish without provenance.

Transactions remain single-file and cooperative, not a multi-file or race-free filesystem sandbox. Native shell writes bypass edit hooks. Directory metadata is not fsynced; crash locks may require manual inspection. Telemetry remains outside the content transaction. This candidate does not duplicate VectorProof's separate audit/HMAC work.
Transactions remain single-file and cooperative, not a multi-file or race-free filesystem sandbox. Native shell writes bypass edit hooks. Directory metadata is not fsynced; crash locks may require manual inspection. Telemetry remains outside the content transaction. This integrated candidate includes the VectorProof audit/HMAC changes from PR #9: landed evidence is covered by the local hash chain and optional HMAC. Logging is best effort, the plan hash is not the complete effective policy, and no public-key attestation or durable external anchoring is provided.
