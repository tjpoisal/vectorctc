import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { tierCovers, verifyLicense, type LicenseClaims, type Tier } from "./license.js";

/**
 * Where the activated license lives. Resolution order:
 *   1. VECTORCTC_LICENSE_KEY env (CI / containers; nothing written to disk)
 *   2. VECTORCTC_LICENSE_FILE env (explicit path)
 *   3. $XDG_CONFIG_HOME/vectorctc/license.json, else ~/.config/vectorctc/license.json
 *      (%APPDATA%\vectorctc\license.json on Windows)
 * A missing, expired or invalid license degrades to the free Solo tier.
 * It never blocks the core gate: licensing gates Pro features only.
 */

export interface LicenseStatus {
  tier: Tier;
  source: "env" | "file" | "none";
  file: string | null;
  claims: LicenseClaims | null;
  /** Why the held key does not grant its tier, when it doesn't. */
  problem: string | null;
}

export function licenseFilePath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.VECTORCTC_LICENSE_FILE) return path.resolve(env.VECTORCTC_LICENSE_FILE);
  if (process.platform === "win32" && env.APPDATA) return path.join(env.APPDATA, "vectorctc", "license.json");
  const configHome = env.XDG_CONFIG_HOME ?? path.join(env.HOME ?? os.homedir(), ".config");
  return path.join(configHome, "vectorctc", "license.json");
}

function readStoredToken(file: string): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { token?: unknown };
    return typeof parsed.token === "string" && parsed.token.trim() ? parsed.token.trim() : null;
  } catch {
    return null;
  }
}

export function licenseStatus(options: { env?: NodeJS.ProcessEnv; now?: Date; publicKeyPem?: string } = {}): LicenseStatus {
  const env = options.env ?? process.env;
  const file = licenseFilePath(env);
  const envToken = env.VECTORCTC_LICENSE_KEY?.trim();
  const token = envToken || readStoredToken(file);
  if (!token) return { tier: "solo", source: "none", file, claims: null, problem: null };
  const check = verifyLicense(token, {
    ...(options.now ? { now: options.now } : {}),
    ...(options.publicKeyPem ? { publicKeyPem: options.publicKeyPem } : {}),
  });
  const source = envToken ? "env" : "file";
  if (!check.ok) return { tier: "solo", source, file, claims: null, problem: check.message };
  return { tier: check.claims.tier, source, file, claims: check.claims, problem: null };
}

/** Verify then persist a key. Throws with the verification message on a bad key; writes nothing. */
export function activateLicense(
  token: string,
  options: { env?: NodeJS.ProcessEnv; now?: Date; publicKeyPem?: string } = {},
): { file: string; claims: LicenseClaims } {
  const check = verifyLicense(token, {
    ...(options.now ? { now: options.now } : {}),
    ...(options.publicKeyPem ? { publicKeyPem: options.publicKeyPem } : {}),
  });
  if (!check.ok) throw new Error(check.message);
  const file = licenseFilePath(options.env ?? process.env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ token: token.trim(), activatedAt: new Date().toISOString() }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Filesystem may not support modes (e.g. some Windows volumes); the key is a bearer token, best effort.
  }
  return { file, claims: check.claims };
}

export function deactivateLicense(options: { env?: NodeJS.ProcessEnv } = {}): { file: string; removed: boolean } {
  const file = licenseFilePath(options.env ?? process.env);
  try {
    fs.unlinkSync(file);
    return { file, removed: true };
  } catch {
    return { file, removed: false };
  }
}

/**
 * Gate a Pro/Team feature. Returns an error message to show the user, or
 * null when the held tier covers the feature. Callers must only gate
 * features added for paid tiers — the Apache-2.0 Solo core stays free.
 */
export function requireTier(
  required: Exclude<Tier, "solo">,
  feature: string,
  options: { env?: NodeJS.ProcessEnv; now?: Date; publicKeyPem?: string } = {},
): string | null {
  const status = licenseStatus(options);
  if (tierCovers(status.tier, required)) return null;
  const held = status.problem
    ? `Your stored license does not currently grant access: ${status.problem}`
    : status.tier === "solo"
      ? "You are on the free Solo tier."
      : `Your license is ${status.tier}.`;
  return `${feature} requires VectorCTC ${required === "team" ? "Team" : "Pro"}. ${held} ` +
    `Buy at https://vectorctc.com, then run: ctc license activate <key>. ` +
    `The free Solo core (gate, hooks, MCP, reports already shipped) is unaffected.`;
}
