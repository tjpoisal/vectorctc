# VectorCTC 3.0 candidate distribution

Candidate: `3.0.0-rc.1`. The integrated release combines rc.2 enforcement fixes from PR #10, landed audit-evidence changes from PR #9, and the current prerelease safeguards. rc.1 is the prior runtime baseline, not the current feature description. All CLI/MCP protocols and Apache-2.0 remain compatible.

The older `launch/distribution-readiness` branch targets 0.5.0 and is superseded by the v2 packaging workflow. Do not publish its hard-coded tarball or replace current main with that branch.

## Verify and pack

```sh
npm ci --no-audit --no-fund
npm run check
npm pack --json
npm run smoke:install -- ./vectorctc-3.0.0-rc.1.tgz
npm publish ./vectorctc-3.0.0-rc.1.tgz --dry-run --tag next --access public
```

`prepack` builds the package. Inspect the inventory for both CLI aliases, `dist/index.js`, declarations, runtime data, license/notices, README, changelog and candidate/integration/release docs. `smoke:install` accepts an exact tarball, or packs a fresh one when no path is supplied. It verifies consumer declarations, both CLI aliases, MCP discovery, allowed writes, patches, reads, rejected writes, byte hashes and authenticated audit records. CI also packages and tests the VSIX in a real extension host.

## Publish the prerelease

Read `npm view vectorctc versions dist-tags --json` immediately before publishing. E404 does not prove publisher ownership. Never overwrite a published version. If this candidate already exists and differs, bump the reviewed core/editor manifests and both lockfiles to a new candidate version and repeat verification.

The manual GitHub Release workflow defaults to dry-run, requires an rc version, checks the code, packs and installs the exact artifact, uploads it for inspection, then publishes that same tarball with provenance and explicit `--tag next`. Package metadata also defaults to `next`. Run on the exact reviewed ref with `dry-run=true` first. Authenticated publication requires an authorized npm token in the npm environment/repository or a verified trusted publisher. Do not disable provenance to work around missing authentication. A dry run does not prove publisher ownership or registry availability.

At the start of this audit (2026-12-08), registry lookup returned E404 and local authentication returned E401; repository/npm-environment token listings were empty. Keep npm instructions labeled pending until publication is verified.

After publication:

```sh
npm view vectorctc@3.0.0-rc.1 version dist.integrity dist.tarball --json
npm view vectorctc dist-tags --json
npm install --save-dev --save-exact vectorctc@3.0.0-rc.1
npx --no-install vectorctc --version
```

Confirm `next` points to the candidate and no `latest` promotion occurred. Stable qualification requires the actual supported client journeys described in [integration status](integration-status.md), exact-head CI and publisher/provenance verification. No stable promotion is authorized by this prerelease procedure.

Rollback uses a previously verified tarball/VSIX and reviewed configuration backups. Move `next` to a known candidate or remove the tag; do not overwrite registry versions or delete customer source. Single-file transaction locks/stages require manual inspection after a crash.
