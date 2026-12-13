# VectorCTC for VS Code (release candidate)

Shows findings from the same CLI used by the pre-write gate and CI. Requires Node 20.11+ and a locally installed VectorCTC CLI (`npm install --save-dev --save-exact vectorctc@2.0.0-rc.2` once the candidate is published, or install the reviewed local tarball).

The default command is `npx --no-install -- vectorctc`: opening a workspace does not download a CLI. Configure `vectorctc.command` as an array, for example `["node", "/absolute/path/vectorctc/dist/index.js"]` for a source checkout.

Diagnostics check unsaved buffers on open, save and while typing. Quick fixes are checked by the CLI before application. No CLI runs in untrusted or virtual workspaces. Requests time out after 15 seconds; stale results are discarded. A failed or malformed CLI response produces a `CTC_UNAVAILABLE` warning, never a clean result. Commands use document-scoped configuration in multi-root workspaces. Editing or closing a document, or disposing the extension, cancels pending checks; stale quick fixes are discarded.

Build a local VSIX with `npm ci --prefix integrations/vscode` and `npm run package --prefix integrations/vscode`. Run the real extension-host smoke with `npm run smoke:vscode` from the repository root (Linux needs a display, such as `xvfb-run -a`). It checks activation, blocked-code diagnostics and clean unsaved-buffer diagnostics. This does not verify Marketplace publisher ownership or live Copilot agent tool selection.

Not published to the VS Code Marketplace.
