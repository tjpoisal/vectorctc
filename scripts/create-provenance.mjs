import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import console from "node:console";

// Use the exact same signer/verifier as the pinned npm CLI. This runs only on
// GitHub-hosted CI; the npm login remains on the maintainer's own machine.
assert.equal(process.env.GITHUB_ACTIONS, "true", "Provenance must be generated in GitHub Actions");
assert.ok(process.env.ACTIONS_ID_TOKEN_REQUEST_URL, "The workflow needs id-token: write");
const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
const npmRequire = createRequire(path.join(globalRoot, "npm/package.json"));
assert.equal(npmRequire("./package.json").version, "10.9.7", "Revalidate npm signer before changing its pinned version");
const { generateProvenance, verifyProvenance } = npmRequire("./node_modules/libnpmpublish/lib/provenance.js");
const npa = npmRequire("npm-package-arg");
const tarball = path.resolve(process.argv[2]);
const bytes = fs.readFileSync(tarball);
const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
const subject = { name: npa.toPurl(npa(`${manifest.name}@${manifest.version}`)), digest: { sha512: createHash("sha512").update(bytes).digest("hex") } };
const bundlePath = `${tarball}.sigstore`;
fs.writeFileSync(bundlePath, `${JSON.stringify(await generateProvenance([subject], {}))}\n`);
await verifyProvenance(subject, bundlePath);
const metadata = { name: manifest.name, version: manifest.version, sourceCommit: process.env.GITHUB_SHA, sha256: createHash("sha256").update(bytes).digest("hex"), sha512: subject.digest.sha512, provenance: path.basename(bundlePath) };
fs.writeFileSync("npm-release-metadata.json", `${JSON.stringify(metadata, null, 2)}\n`);
console.log(JSON.stringify(metadata));
