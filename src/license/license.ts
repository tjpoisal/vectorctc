import crypto from "node:crypto";

/**
 * Offline license keys for VectorCTC Pro / Team.
 *
 * A key is an Ed25519-signed token: `vctc1.<base64url(claims)>.<base64url(signature)>`.
 * The CLI embeds only the public key and verifies locally — no account, no
 * phone-home, consistent with the local-first core. The private key lives
 * only in the issuer's environment (see docs/monetization.md); it is never
 * committed. Operators who rotate keys can point the CLI at a replacement
 * public key with VECTORCTC_LICENSE_PUBLIC_KEY (PEM) and must ship a build
 * embedding the new public key before selling keys signed with it.
 *
 * Honest limit of offline keys: they cannot be revoked before expiry.
 * Keys are therefore issued with a bounded lifetime (default 13 months,
 * covering an annual term plus grace) and renewed by reissue.
 */

export type Tier = "solo" | "pro" | "team";

export const TIER_RANK: Record<Tier, number> = { solo: 0, pro: 1, team: 2 };

export interface LicenseClaims {
  v: 1;
  iss: "vectorctc";
  /** Subject: customer email or Stripe customer id. */
  sub: string;
  tier: Exclude<Tier, "solo">;
  seats: number;
  /** Issued-at, epoch seconds. */
  iat: number;
  /** Expiry, epoch seconds. */
  exp: number;
  /** Stripe checkout session / invoice id this key was issued for, when known. */
  ref?: string;
}

export const LICENSE_TOKEN_PREFIX = "vctc1";

/**
 * Public half of the production signing pair. The private half is held by
 * the operator (issuer env VECTORCTC_LICENSE_PRIVATE_KEY) and is not in
 * this repository.
 */
export const EMBEDDED_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAjrdw0IRemIi62vtaIEIjyNuux02ACb5EnWpo7fMhXmo=
-----END PUBLIC KEY-----
`;

/** Public keys accepted by a normal distributed client, including legacy compatibility. */
export const PRODUCTION_LICENSE_PUBLIC_KEYS = [
  EMBEDDED_PUBLIC_KEY_PEM,
  `-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAbnt7Yq86GKJSAlFfBapnMrYxakyou4jQ6h2Di3KZcZ0=\n-----END PUBLIC KEY-----\n`,
] as const;

const b64url = (buf: Buffer): string => buf.toString("base64url");

export function issueLicense(
  claims: Omit<LicenseClaims, "v" | "iss">,
  privateKeyPem: string,
): string {
  const full: LicenseClaims = { v: 1, iss: "vectorctc", ...claims };
  const payload = b64url(Buffer.from(JSON.stringify(full), "utf8"));
  const signingInput = `${LICENSE_TOKEN_PREFIX}.${payload}`;
  const signature = crypto.sign(null, Buffer.from(signingInput, "utf8"), privateKeyPem);
  return `${signingInput}.${b64url(signature)}`;
}

export type LicenseCheck =
  | { ok: true; claims: LicenseClaims }
  | { ok: false; reason: "malformed" | "bad-signature" | "expired" | "wrong-issuer" | "unknown-tier"; message: string };

function parseClaims(raw: unknown): LicenseClaims | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (c.v !== 1 || typeof c.sub !== "string" || typeof c.iat !== "number" || typeof c.exp !== "number") return null;
  if (c.tier !== "pro" && c.tier !== "team") return null;
  const seats = typeof c.seats === "number" && Number.isFinite(c.seats) && c.seats >= 1 ? Math.floor(c.seats) : 1;
  return {
    v: 1,
    iss: "vectorctc",
    sub: c.sub,
    tier: c.tier,
    seats,
    iat: c.iat,
    exp: c.exp,
    ...(typeof c.ref === "string" ? { ref: c.ref } : {}),
  };
}

export function verifyLicense(
  token: string,
  options: { publicKeyPem?: string; now?: Date } = {},
): LicenseCheck {
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== LICENSE_TOKEN_PREFIX || !parts[1] || !parts[2]) {
    return { ok: false, reason: "malformed", message: "License key is malformed. Expected a key starting with 'vctc1.' — copy the whole key from your purchase page." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as unknown;
  } catch {
    return { ok: false, reason: "malformed", message: "License key payload could not be read. Copy the whole key from your purchase page." };
  }
  const issuer = (parsed as Record<string, unknown> | null)?.iss;
  if (issuer !== "vectorctc") {
    return { ok: false, reason: "wrong-issuer", message: "License key was not issued by VectorCTC." };
  }
  const claims = parseClaims(parsed);
  if (!claims) {
    return { ok: false, reason: "unknown-tier", message: "License key does not name a known tier (pro or team)." };
  }
  const override = options.publicKeyPem ?? process.env.VECTORCTC_LICENSE_PUBLIC_KEY;
  const publicKeys = override ? [override] : PRODUCTION_LICENSE_PUBLIC_KEYS;
  let valid = false;
  try {
    valid = publicKeys.some(publicKeyPem => crypto.verify(
      null,
      Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"),
      publicKeyPem,
      Buffer.from(parts[2]!, "base64url"),
    ));
  } catch {
    valid = false;
  }
  if (!valid) {
    return { ok: false, reason: "bad-signature", message: "License key signature does not verify. The key may be altered, truncated, or issued for a different product." };
  }
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (claims.exp <= nowSeconds) {
    return { ok: false, reason: "expired", message: `License expired on ${new Date(claims.exp * 1000).toISOString().slice(0, 10)}. Renew to restore ${claims.tier} features; the free Solo core keeps working.` };
  }
  return { ok: true, claims };
}

/** True when `held` covers `required` (team covers pro, pro covers solo). */
export function tierCovers(held: Tier, required: Tier): boolean {
  return TIER_RANK[held] >= TIER_RANK[required];
}
