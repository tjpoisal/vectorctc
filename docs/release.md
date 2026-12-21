# VectorCTC 3.1 distribution

The GitHub release covers the local CLI, MCP server and SDK. The VSIX is a separate download. Marketplace publication, registry availability and individual host qualification are tracked separately. See [integration evidence](integration-status.md).

Require all matrix tests, the real VS Code smoke check and the dependency audit. Build on reviewed main, validate both CLI aliases and MCP from the packed archive, attest the output and compare the downloaded SHA-256 hashes. Verify with `gh attestation verify vectorctc-3.1.0.tgz --repo tjpoisal/vectorctc`. Use the identical version for the VSIX. Keep previous versions available for rollback.

## npm

Run the Release workflow in dry-run mode first. Require an authorized npm publisher and provenance. Verify the exact package version and dist-tags before and after publication. Never overwrite an existing version. If publication fails, distribute the GitHub artifact and disclose registry status.

## Verify and pack

```sh
npm ci --no-audit --no-fund
npm run check
npm pack --json
npm run smoke:install -- ./vectorctc-3.1.0.tgz
npm publish ./vectorctc-3.1.0.tgz --dry-run --tag latest --access public
```

`prepack` builds the package. Inspect the inventory for both CLI aliases, `dist/index.js`, declarations, runtime data, license/notices, README, changelog and candidate/integration/release docs. `smoke:install` accepts an exact tarball, or packs a fresh one when no path is supplied. It verifies consumer declarations, both CLI aliases, MCP discovery, allowed writes, patches, reads, rejected writes, byte hashes and authenticated audit records. CI also packages and tests the VSIX in a real extension host.

