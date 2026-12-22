# Vector CTC 3.5 registry release gate

The local MCP transport uses stdio (`npx -y vectorctc@3.5.0 serve`). The manifest is preparation only; do not publish it until the matching npm package is actually available, contains the matching mcpName, and the release and installed-artifact tests pass.

The existing npm package requires an authorized publisher. Configure npm Trusted Publishing for repository tjpoisal/vectorctc, workflow release.yml, environment npm. The workflow uses an npm release that supports OIDC. No long-lived token is required if npm trusts the workflow. Verify the actual npm version and package metadata after publishing before publishing server.json with the official mcp-publisher CLI using GitHub namespace authorization. Check the official registry API for the resulting entry.

Vector CTC is workspace-local. Do not advertise a public HTTP endpoint or configure Cloudflare MCP Portals with a website URL. Remote operation requires a separate authenticated workspace-isolated deployment and an independent real-client test. The local client configuration and enforcement boundaries are documented in README.md.

Unimatrix 4.0 is separate; its remote OAuth MCP endpoint is https://www.deployunimatrix.com/api/mcp.
