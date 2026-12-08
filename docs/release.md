# v2 candidate distribution

As checked on 2026-12-08, npm returns E404 for `vectorctc`; no registry release or `latest` tag is confirmed. Main is `666032ad3b5f3936820e1d12e42c576ef0d3f44e`, version `2.0.0-rc.1`. This documentation update preserves that runtime. PR #10 (`codex/v2-enforced-readiness`, rc.2) and PR #9 (VectorProof) are separate unmerged candidates; do not advertise their behavior as rc.1.

The older `launch/distribution-readiness` branch targets 0.5.0 and diverges from main. Do not publish its hard-coded 0.5.0 tarball as v2 or replace main with that branch.

## Verify and pack

```sh
npm ci --no-audit --no-fund
npm run check
npm run smoke:install
npm pack --json
npm publish --dry-run --tag next --access public
```

Inspect the pack listing for `dist/index.js`, both CLI aliases, runtime data, license, notices, README, changelog and `docs/v2-readiness.md`. Install the exact tarball in a fresh project. `smoke:install` tests both aliases, MCP discovery, a gated write and verified evidence. CI also packages and exercises the VS Code extension host. Local and CI tests do not establish real-client enforcement.

## Publish only the prerelease

Read `npm view vectorctc versions dist-tags --json` immediately before publishing. E404 means there is no public package at that name; it does not prove publisher ownership. Never reuse an existing version. If rc.1 already exists and differs, select a new reviewed candidate version and update both manifests and lockfiles before checking again.

The manual GitHub Release workflow defaults to dry-run, requires an rc version, runs checks and installed-package smoke tests, and publishes with provenance and explicit `--tag next`. Package metadata also defaults to `next`. Invoke on the exact reviewed branch/commit with `dry-run=true` first, then `dry-run=false` only after CI and artifact inspection pass. Publishing requires a valid npm token or configured trusted publisher; local authentication currently returns E401 and repository secret listing shows no NPM_TOKEN. Do not disable provenance to work around missing credentials.

After publication:

```sh
npm view vectorctc@2.0.0-rc.1 version dist.integrity dist.tarball --json
npm view vectorctc dist-tags --json
npm install --save-dev --save-exact vectorctc@2.0.0-rc.1
npx --no-install vectorctc --version
```

Confirm `next` points to the published candidate and no `latest` promotion occurred. Only then change public copy from “unpublished” to the actual registry result. Stable promotion requires live integration qualification, publisher/provenance verification and separate authorization. Roll back a bad prerelease by moving `next` to a previously verified candidate or removing the tag; do not overwrite versions.
