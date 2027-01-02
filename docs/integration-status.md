# Integration qualification for VectorCTC 3.0

The CLI, MCP APIs and client configuration use the same local gate. Enforcement depends on the path actually used and the client honoring its configuration. No universal interception is claimed.

Optional semantic review can explicitly target a self-hosted vLLM endpoint, including an operator-provisioned adapted LastKV model. Configuration and local HTTP protocol tests are implemented; adapted-model quality, GPU savings and production acceptance are unverified. See [LastKV evaluation](lastkv-evaluation.md). Deterministic write enforcement remains independent of inference-cache state.

| Surface | Qualification | Remaining boundary |
| --- | --- | --- |
| Installed CLI and MCP | Consumer declarations, both aliases, tool discovery, write, patch, read, rejected write and byte-hash evidence are exercised by `smoke:install`. The installed smoke also checks HMAC records for real commits. | Native writes outside these tools bypass the gate. |
| Claude Code | Installer preservation/idempotence and hook payload/denial regressions are tested. | Claude Code 2.1.202 reports a saved Pro login, but the live attempt in this audit returned API 401 (invalid OAuth access token) before any hook call or write. Reauthentication and real-client qualification are pending. Shell writes bypass edit hooks. |
| Cursor | Installer preservation and supported hook response/payload behavior are tested. | Cursor is not installed on this test machine. Real-client coverage remains unverified; project settings do not remove native edit tools. |
| Copilot | Generated custom-agent tool restrictions, MCP configuration and advisory-default distinction are tested. | Actual Copilot custom-agent selection and enforcement remain unverified. The default agent is advisory. |
| VS Code extension | Trusted-workspace checks, diagnostics, stale/cancelled subprocesses, unavailable CLI warnings, recovery and held/allowed quick fixes are covered by runtime and extension-host checks. | This qualifies the extension, not Copilot. Marketplace publisher ownership and publication remain unverified. |
| Git/CI/watch | Existing regression checks exercise commit checks and snapshot restoration. | Git hooks can be bypassed; watch restores after a write. Configure required CI separately. |

The local audit log includes verified landed evidence and a fingerprint of the evaluated plan/configuration. `CTC_AUDIT_HMAC_KEY` authenticates records with a shared key. Logging is best effort and outside the content transaction. The chain has no external anchor or public-key verifier; it does not detect every truncation or coordinate concurrent logging processes. It is not a correctness certificate or the full effective-policy digest.
