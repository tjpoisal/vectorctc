import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { issueLicense, tierCovers, verifyLicense } from "../src/license/license.js";
import { activateLicense, deactivateLicense, licenseStatus, requireTier } from "../src/license/store.js";
import { proInsights, renderInsightsCsv } from "../src/pro/insights.js";
import {
  createCheckoutSession,
  handleStripeEvent,
  stripeIssuerHandler,
  tierForPriceId,
  verifyStripeSignature,
  type IssuerConfig,
} from "../src/billing/stripe-issuer.js";

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const publicPem = publicKey.export({ type: "spki", format: "pem" }) as string;
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const now = new Date("2026-12-21T12:00:00Z");
const iat = Math.floor(now.getTime() / 1000);

const proToken = issueLicense({ sub: "dev@example.com", tier: "pro", seats: 1, iat, exp: iat + 86_400 * 30 }, privatePem);
const teamToken = issueLicense({ sub: "team@example.com", tier: "team", seats: 5, iat, exp: iat + 86_400 * 30 }, privatePem);
const expiredToken = issueLicense({ sub: "dev@example.com", tier: "pro", seats: 1, iat: iat - 86_400 * 400, exp: iat - 86_400 }, privatePem);

const tmpDirs: string[] = [];
function tmpEnv(): NodeJS.ProcessEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vctc-license-"));
  tmpDirs.push(dir);
  return { VECTORCTC_LICENSE_FILE: path.join(dir, "license.json") };
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("license keys", () => {
  it("valid Pro key verifies and activates", () => {
    const check = verifyLicense(proToken, { publicKeyPem: publicPem, now });
    expect(check.ok).toBe(true);
    const env = tmpEnv();
    const { claims } = activateLicense(proToken, { env, publicKeyPem: publicPem, now });
    expect(claims.tier).toBe("pro");
    const status = licenseStatus({ env, publicKeyPem: publicPem, now });
    expect(status.tier).toBe("pro");
    expect(status.source).toBe("file");
    expect(requireTier("pro", "Pro insights", { env, publicKeyPem: publicPem, now })).toBeNull();
    expect(requireTier("team", "Multi-repo insights", { env, publicKeyPem: publicPem, now })).toContain("requires VectorCTC Team");
  });

  it("team covers pro; solo covers neither", () => {
    expect(tierCovers("team", "pro")).toBe(true);
    expect(tierCovers("pro", "team")).toBe(false);
    const env = { VECTORCTC_LICENSE_KEY: teamToken };
    expect(licenseStatus({ env, publicKeyPem: publicPem, now }).tier).toBe("team");
    expect(requireTier("team", "x", { env, publicKeyPem: publicPem, now })).toBeNull();
  });

  it("tampered key is rejected and writes nothing", () => {
    const [prefix, payload, signature] = proToken.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ v: 1, iss: "vectorctc", sub: "dev@example.com", tier: "team", seats: 99, iat, exp: iat + 86_400 * 3650 })).toString("base64url");
    const forged = `${prefix}.${forgedPayload}.${signature}`;
    const check = verifyLicense(forged, { publicKeyPem: publicPem, now });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toBe("bad-signature");
    const env = tmpEnv();
    expect(() => activateLicense(forged, { env, publicKeyPem: publicPem, now })).toThrow(/signature/);
    expect(fs.existsSync(env.VECTORCTC_LICENSE_FILE as string)).toBe(false);
    expect(payload).toBeTruthy();
  });

  it("expired key degrades to Solo with a clear reason, core unaffected", () => {
    const env = { VECTORCTC_LICENSE_KEY: expiredToken };
    const status = licenseStatus({ env, publicKeyPem: publicPem, now });
    expect(status.tier).toBe("solo");
    expect(status.problem).toContain("expired");
    expect(requireTier("pro", "Pro insights", { env, publicKeyPem: publicPem, now })).toContain("free Solo core");
  });

  it("no key is Solo; malformed key is Solo with a problem, never a throw", () => {
    expect(licenseStatus({ env: tmpEnv(), publicKeyPem: publicPem, now }).tier).toBe("solo");
    const status = licenseStatus({ env: { VECTORCTC_LICENSE_KEY: "not-a-key" }, publicKeyPem: publicPem, now });
    expect(status.tier).toBe("solo");
    expect(status.problem).toContain("malformed");
  });

  it("deactivate removes the stored key", () => {
    const env = tmpEnv();
    activateLicense(proToken, { env, publicKeyPem: publicPem, now });
    expect(deactivateLicense({ env }).removed).toBe(true);
    expect(licenseStatus({ env, publicKeyPem: publicPem, now }).tier).toBe("solo");
  });
});

const config: IssuerConfig = {
  stripeSecretKey: "sk_test_not_real",
  stripeWebhookSecret: "whsec_test_not_real",
  licensePrivateKeyPem: privatePem,
  priceIds: { pro: "price_pro_test", team: "price_team_test" },
  baseUrl: "https://issuer.example.com",
};

describe("stripe issuer", () => {
  it("maps price ids to tiers", () => {
    expect(tierForPriceId(config, "price_pro_test")).toBe("pro");
    expect(tierForPriceId(config, "price_team_test")).toBe("team");
    expect(tierForPriceId(config, "price_other")).toBeNull();
    expect(tierForPriceId(config, null)).toBeNull();
  });

  it("verifies webhook signatures and rejects tampered/stale ones", () => {
    const body = JSON.stringify({ type: "checkout.session.completed" });
    const t = iat;
    const sig = crypto.createHmac("sha256", config.stripeWebhookSecret).update(`${t}.${body}`).digest("hex");
    expect(verifyStripeSignature(body, `t=${t},v1=${sig}`, config.stripeWebhookSecret, { now })).toBe(true);
    expect(verifyStripeSignature(`${body} `, `t=${t},v1=${sig}`, config.stripeWebhookSecret, { now })).toBe(false);
    expect(verifyStripeSignature(body, `t=${t - 3600},v1=${crypto.createHmac("sha256", config.stripeWebhookSecret).update(`${t - 3600}.${body}`).digest("hex")}`, config.stripeWebhookSecret, { now })).toBe(false);
    expect(verifyStripeSignature(body, null, config.stripeWebhookSecret, { now })).toBe(false);
  });

  it("issues a verifiable Team key from a paid checkout session, seats from quantity", () => {
    const issued = handleStripeEvent(config, {
      type: "checkout.session.completed",
      data: { object: {
        id: "cs_test_123", payment_status: "paid", created: iat,
        customer_details: { email: "buyer@example.com" },
        line_items: { data: [{ price: { id: "price_team_test" }, quantity: 4 }] },
      } },
    }, { now });
    expect(issued?.tier).toBe("team");
    expect(issued?.seats).toBe(4);
    const check = verifyLicense(issued?.token ?? "", { publicKeyPem: publicPem, now });
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.claims.sub).toBe("buyer@example.com");
  });

  it("does not issue for unpaid sessions or unrelated events", () => {
    expect(handleStripeEvent(config, {
      type: "checkout.session.completed",
      data: { object: { id: "cs_test_124", payment_status: "unpaid", metadata: { tier: "pro" } } },
    }, { now })).toBeNull();
    expect(handleStripeEvent(config, { type: "customer.created", data: { object: { id: "cus_1" } } }, { now })).toBeNull();
  });

  it("checkout session helper sends tier metadata and success URL (mocked Stripe)", async () => {
    let seenBody = "";
    const fetchFn = async (_url: string, init: { body?: string }) => {
      seenBody = init.body ?? "";
      return { ok: true, status: 200, json: async () => ({ id: "cs_test_9", url: "https://checkout.stripe.com/test" }), text: async () => "" };
    };
    const session = await createCheckoutSession(config, "pro", { seats: 2, email: "dev@example.com", fetchFn });
    expect(session.url).toContain("checkout.stripe.com");
    const params = new URLSearchParams(seenBody);
    expect(params.get("line_items[0][price]")).toBe("price_pro_test");
    expect(params.get("line_items[0][quantity]")).toBe("2");
    expect(params.get("metadata[tier]")).toBe("pro");
    expect(params.get("success_url")).toContain("/success?session_id={CHECKOUT_SESSION_ID}");
  });

  it("handler rejects bad webhook signatures and serves the key on /success", async () => {
    const fetchFn = async () => ({
      ok: true, status: 200,
      json: async () => ({
        id: "cs_test_777", payment_status: "paid", created: iat,
        customer_details: { email: "buyer@example.com" },
        line_items: { data: [{ price: { id: "price_pro_test" }, quantity: 1 }] },
      }),
      text: async () => "",
    });
    const handler = stripeIssuerHandler(config, { fetchFn });
    const bad = await handler(new Request("https://issuer.example.com/webhook", { method: "POST", body: "{}", headers: { "stripe-signature": "t=1,v1=00" } }));
    expect(bad.status).toBe(400);
    const success = await handler(new Request("https://issuer.example.com/success?session_id=cs_test_777"));
    expect(success.status).toBe(200);
    const page = await success.text();
    expect(page).toContain("ctc license activate vctc1.");
  });
});

describe("pro insights", () => {
  it("buckets decisions by day/agent/rule and renders CSV", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vctc-insights-"));
    tmpDirs.push(root);
    fs.mkdirSync(path.join(root, ".ctc"), { recursive: true });
    const record = (ts: string, decision: string, code?: string) => JSON.stringify({
      v: 1, ts, file: "src/a.ts", decision, surface: "cli", taskId: null, sessionId: null,
      actor: "dev", ms: 1, client: { name: "claude-code", version: "1" }, model: "m1",
      findings: code ? [{ rule: "phantom", code, line: 1, severity: "block" }] : [],
      prev: "0".repeat(64), hash: "f".repeat(64),
    });
    fs.writeFileSync(path.join(root, ".ctc", "findings.jsonl"), [
      record("2026-12-01T10:00:00Z", "held", "PHANTOM_SYMBOL"),
      record("2026-12-01T11:00:00Z", "cleared"),
      record("2026-12-20T10:00:00Z", "cleared"),
      record("2026-12-20T11:00:00Z", "cleared"),
    ].join("\n") + "\n");
    const insights = proInsights([root], { days: 40, now });
    expect(insights.decisions).toBe(4);
    expect(insights.held).toBe(1);
    expect(insights.byDay).toHaveLength(2);
    expect(insights.byRule[0]?.code).toBe("PHANTOM_SYMBOL");
    expect(insights.holdRateDelta).toBeLessThan(0);
    const csv = renderInsightsCsv(insights);
    expect(csv).toContain("day,2026-12-01,2,1,1,0,0.5000");
    expect(csv).toContain("rule,PHANTOM_SYMBOL,,1,,,");
  });
});
