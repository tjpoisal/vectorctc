#!/usr/bin/env node
/* global process, console */
/**
 * Mint a fresh Ed25519 license signing pair.
 *
 * Usage: node scripts/generate-license-keys.mjs [private-key-output-path]
 *
 * The private key is written to the given path (default
 * ./vectorctc-license-private.pem, mode 0600) and must go straight into
 * the issuer's secret store as VECTORCTC_LICENSE_PRIVATE_KEY. Never commit
 * it. Embed the printed public key as EMBEDDED_PUBLIC_KEY_PEM in
 * src/license/license.ts and ship that build before selling keys signed
 * with the new private key.
 */
import crypto from "node:crypto";
import fs from "node:fs";

const out = process.argv[2] ?? "vectorctc-license-private.pem";
if (fs.existsSync(out)) {
  console.error(`${out} already exists; refusing to overwrite a signing key.`);
  process.exit(1);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
fs.writeFileSync(out, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
console.log(`Private key written to ${out} (keep secret, never commit).`);
console.log("Public key — embed as EMBEDDED_PUBLIC_KEY_PEM in src/license/license.ts:\n");
console.log(publicKey.export({ type: "spki", format: "pem" }));
