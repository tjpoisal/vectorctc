import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import { billingConfig, checkoutService, purchaseLicense, type BillingConfig, type Purchase } from "../src/billing/checkout-service.js";
import { verifyLicense } from "../src/license/license.js";
import worker from "../src/billing/worker.js";

const pair = crypto.generateKeyPairSync("ed25519");
const config: BillingConfig = {
  origin: "https://vectorctc.com", livemode: false, stripeKey: "sk_test_fixture", webhookSecret: "test-webhook-secret",
  privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), automaticTax: false, managedPayments: false,
  prices: { pro: { month: "price_pro_month", year: "price_pro_year" }, team: { month: "price_team_month", year: "price_team_year" } },
};
const now = new Date("2026-12-27T12:00:00Z"), start = Math.floor(now.getTime() / 1000) - 86400;
const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
function purchase(tier: "pro" | "team" = "pro", interval: "month" | "year" = "month"): Purchase {
  return { id: "cs_test_purchase", livemode: false, mode: "subscription", status: "complete", payment_status: "paid", customer: "cus_test",
    line_items: { data: [{ price: { id: config.prices[tier][interval] } }] },
    subscription: { id: "sub_test", livemode: false, customer: "cus_test", status: "active", latest_invoice: { id: "in_test", livemode: false, status: "paid", customer: "cus_test" },
      items: { data: [{ price: { id: config.prices[tier][interval], recurring: { interval, interval_count: 1 } }, quantity: tier === "team" ? 4 : 1,
        current_period_start: start, current_period_end: start + (interval === "month" ? 31 : 365) * 86400 }] } } };
}
const formRequest = (path: string, fields: Record<string, string>, origin = config.origin) => new Request(`${config.origin}${path}`, {
  method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields),
});
const selection = { tier: "pro", interval: "month", seats: "1", request_id: "00000000-0000-4000-a000-000000000001" };

describe("paid-period license fulfillment", () => {
  it.each(["pro", "team"] as const)("fulfills %s monthly and annual purchases with the purchased expiry", tier => {
    for (const interval of ["month", "year"] as const) {
      const p = purchase(tier, interval), license = purchaseLicense(config, p, now)!;
      expect(license.tier).toBe(tier);
      const checked = verifyLicense(license.token, { publicKeyPem, now });
      expect(checked.ok).toBe(true);
      if (checked.ok) {
        expect(checked.claims.exp).toBe(p.subscription.items.data[0]!.current_period_end);
        expect(checked.claims.seats).toBe(tier === "team" ? 4 : 1);
      }
    }
  });
  it.each(["unpaid", "no_payment_required", ""])("does not fulfill an unconfirmed payment (%s)", status => {
    const p = purchase(); p.payment_status = status; expect(purchaseLicense(config, p, now)).toBeNull();
  });
  it.each(["past_due", "canceled", "unpaid", "trialing", "paused"])("does not refresh a %s subscription", status => {
    const p = purchase(); p.subscription.status = status; expect(purchaseLicense(config, p, now)).toBeNull();
  });
  it("requires matching customers and a paid current invoice", () => {
    const p = purchase(); p.subscription.customer = "cus_other"; expect(purchaseLicense(config, p, now)).toBeNull();
    const p2 = purchase(); p2.subscription.latest_invoice.status = "open"; expect(purchaseLicense(config, p2, now)).toBeNull();
    const p3 = purchase(); p3.subscription.latest_invoice.customer = "cus_other"; expect(purchaseLicense(config, p3, now)).toBeNull();
  });
  it("rejects unknown prices and cannot use metadata to grant a license", () => {
    const p = purchase(); p.subscription.items.data[0]!.price.id = "price_unknown"; expect(purchaseLicense(config, p, now)).toBeNull();
    const p2 = purchase(); p2.line_items.data[0]!.price.id = "price_unknown"; expect(purchaseLicense(config, p2, now)).toBeNull();
  });
  it("rejects mixed, truncated and incomplete line-item collections", () => {
    const p = purchase(); p.subscription.items.data.push(p.subscription.items.data[0]!); expect(purchaseLicense(config, p, now)).toBeNull();
    const p2 = purchase(); p2.line_items.has_more = true; expect(purchaseLicense(config, p2, now)).toBeNull();
    const p3 = purchase(); p3.line_items.data = []; expect(purchaseLicense(config, p3, now)).toBeNull();
  });
  it.each([0, -1, 1.5, 1001, Number.NaN])("rejects invalid seat quantity %s", seats => {
    const p = purchase(); p.subscription.items.data[0]!.quantity = seats; expect(purchaseLicense(config, p, now)).toBeNull();
  });
  it("rejects expired, future, excessive or mismatched billing periods", () => {
    for (const end of [start - 1, start + 86400, start + 395 * 86400]) {
      const p = purchase(); p.subscription.items.data[0]!.current_period_end = end; expect(purchaseLicense(config, p, now)).toBeNull();
    }
    const p = purchase(); p.subscription.items.data[0]!.current_period_start = start + 10 * 86400; expect(purchaseLicense(config, p, now)).toBeNull();
    const p2 = purchase(); p2.subscription.items.data[0]!.price.recurring.interval = "year"; expect(purchaseLicense(config, p2, now)).toBeNull();
  });
  it("renews deterministically from Stripe's new paid period", () => {
    const p = purchase(), first = purchaseLicense(config, p, now)!;
    expect(purchaseLicense(config, p, now)!.token).toBe(first.token);
    const next = new Date(now.getTime() + 31 * 86400000);
    p.subscription.items.data[0]!.current_period_start += 31 * 86400;
    p.subscription.items.data[0]!.current_period_end += 31 * 86400;
    const renewed = purchaseLicense(config, p, next)!;
    expect(renewed.expires).toBeGreaterThan(first.expires);
    expect(verifyLicense(first.token, { publicKeyPem, now: next }).ok).toBe(false);
    expect(verifyLicense(renewed.token, { publicKeyPem, now: next }).ok).toBe(true);
  });
});

describe("checkout and customer routes", () => {
  it("renders the approved prices and a unique retry identifier", async () => {
    const handler = checkoutService(config), response = await handler(new Request(`${config.origin}/buy?tier=team`));
    const body = await response.text(); expect(body).toContain("$49 per seat"); expect(body).toContain("$468 per seat");
    expect(body).toContain('name="request_id"'); expect(response.headers.get("cache-control")).toBe("no-store");
  });
  it("creates exactly the server-selected price and preserves the retry key", async () => {
    let sent = new URLSearchParams(), retry = "";
    const handler = checkoutService(config, { fetcher: async (url, init) => {
      if (url.includes("/prices/")) return Response.json({ livemode: false, active: true, currency: "usd", unit_amount: 2400, recurring: { interval: "month", interval_count: 1 } });
      sent = new URLSearchParams(String(init.body)); retry = new Headers(init.headers).get("Idempotency-Key")!;
      return Response.json({ livemode: false, id: "cs_test_created", url: "https://checkout.stripe.com/c/pay/test" });
    } });
    const response = await handler(formRequest("/checkout", { ...selection, price: "price_attacker" }));
    expect(response.status).toBe(303); expect(sent.get("line_items[0][price]")).toBe(config.prices.pro.month);
    expect(sent.get("mode")).toBe("subscription"); expect(sent.get("managed_payments[enabled]")).toBe("false"); expect(retry).toBe(`vctc:${selection.request_id}`);
  });
  it.each(["0", "-1", "1.5", "1001", "1e2"])("rejects seat input %s before contacting Stripe", async seats => {
    const handler = checkoutService(config, { fetcher: async () => { throw new Error("Must not call Stripe"); } });
    expect((await handler(formRequest("/checkout", { ...selection, seats }))).status).toBe(400);
  });
  it("rejects a cross-site request and an unapproved billing interval", async () => {
    const handler = checkoutService(config);
    expect((await handler(formRequest("/checkout", selection, "https://other.test"))).status).toBe(403);
    expect((await handler(formRequest("/checkout", { ...selection, interval: "week" }))).status).toBe(400);
  });
  it("serves an exact allowlisted sandbox origin and returns Stripe to that origin", async () => {
    const sandbox = "https://vectorctc-billing-sandbox.tpoisa1.workers.dev";
    let sent = new URLSearchParams();
    const handler = checkoutService({ ...config, allowedOrigins: [config.origin, sandbox] }, { fetcher: async (url, init) => {
      if (url.includes("/prices/")) return Response.json({ livemode: false, active: true, currency: "usd", unit_amount: 2400, recurring: { interval: "month", interval_count: 1 } });
      sent = new URLSearchParams(String(init.body));
      return Response.json({ livemode: false, id: "cs_test_created", url: "https://checkout.stripe.com/c/pay/test" });
    } });
    const response = await handler(new Request(`${sandbox}/checkout`, { method: "POST",
      headers: { origin: sandbox, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(selection) }));
    expect(response.status).toBe(303);
    expect(sent.get("success_url")).toBe(`${sandbox}/success?session_id={CHECKOUT_SESSION_ID}`);
    expect(sent.get("cancel_url")).toBe(`${sandbox}/cancelled`);
    expect((await handler(new Request(`${sandbox}/buy?tier=pro`))).status).toBe(200);
    const buy = await handler(new Request(`${sandbox}/buy?tier=pro`));
    expect(buy.headers.get("content-security-policy")).toContain("form-action 'self' https://checkout.stripe.com https://billing.stripe.com");
  });
  it("rejects cross-origin posts between allowlisted hosts and unlisted workers.dev hosts", async () => {
    const sandbox = "https://vectorctc-billing-sandbox.tpoisa1.workers.dev";
    const handler = checkoutService({ ...config, allowedOrigins: [config.origin, sandbox] },
      { fetcher: async () => { throw new Error("Must not call Stripe"); } });
    const post = (host: string, origin: string) => handler(new Request(`${host}/checkout`, { method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(selection) }));
    expect((await post(sandbox, config.origin)).status).toBe(403);
    expect((await post(config.origin, sandbox)).status).toBe(403);
    expect((await post("https://other.tpoisa1.workers.dev", "https://other.tpoisa1.workers.dev")).status).toBe(400);
    expect((await handler(new Request("https://other.tpoisa1.workers.dev/buy"))).status).toBe(400);
  });
  it("accepts Sec-Fetch-Site same-origin when Origin is stripped, rejects cross-site", async () => {
    const fetcher = async (url: string) => url.includes("/prices/")
      ? Response.json({ livemode: false, active: true, currency: "usd", unit_amount: 2400, recurring: { interval: "month", interval_count: 1 } })
      : Response.json({ livemode: false, id: "cs_test_created", url: "https://checkout.stripe.com/c/pay/test" });
    const handler = checkoutService(config, { fetcher });
    const post = (headers: Record<string, string>) => handler(new Request(`${config.origin}/checkout`, { method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(selection) }));
    expect((await post({ "sec-fetch-site": "same-origin" })).status).toBe(303);
    expect((await post({ origin: "null", "sec-fetch-site": "same-origin" })).status).toBe(303);
    expect((await post({ origin: "https://other.test", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await post({})).status).toBe(403);
  });
  it("refuses to charge when the configured price differs from the visible offer", async () => {
    const handler = checkoutService(config, { fetcher: async () => Response.json({ livemode: false, active: true, currency: "usd", unit_amount: 9999, recurring: { interval: "month", interval_count: 1 } }) });
    expect((await handler(formRequest("/checkout", selection))).status).toBe(503);
  });
  it("delivers a verifiable license only after retrieving current Stripe state", async () => {
    let retrieved = "";
    const handler = checkoutService(config, { now, fetcher: async url => { retrieved = url; return Response.json(purchase()); } });
    const response = await handler(new Request(`${config.origin}/success?session_id=cs_test_purchase`));
    expect(response.status).toBe(200); const body = await response.text();
    const token = body.match(/ctc license activate (vctc1\.[A-Za-z0-9_.-]+)/)![1]!;
    expect(verifyLicense(token, { publicKeyPem, now }).ok).toBe(true);
    expect(retrieved).toContain("expand[]=subscription.latest_invoice"); expect(body).toContain("Manage billing or cancel");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });
  it("does not accept malformed or mismatched purchase identifiers", async () => {
    const handler = checkoutService(config, { now, fetcher: async () => Response.json(purchase()) });
    expect((await handler(new Request(`${config.origin}/success?session_id=bad`))).status).toBe(409);
    expect((await handler(new Request(`${config.origin}/success?session_id=cs_test_other`))).status).toBe(409);
  });
  it("binds billing-portal access to the confirmed purchase customer", async () => {
    let sent = new URLSearchParams();
    const handler = checkoutService(config, { fetcher: async (url, init) => {
      if (url.includes("checkout/sessions/")) return Response.json(purchase());
      sent = new URLSearchParams(String(init.body)); return Response.json({ livemode: false, url: "https://billing.stripe.com/p/session/test" });
    } });
    expect((await handler(formRequest("/portal", { session_id: "cs_test_purchase", customer: "cus_attacker" }))).status).toBe(303);
    expect(sent.get("customer")).toBe("cus_test");
  });
  it("returns no secrets or provider body after an upstream failure", async () => {
    const handler = checkoutService(config, { fetcher: async () => new Response("secret customer data", { status: 500 }) });
    const response = await handler(formRequest("/checkout", selection));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain("secret customer data");
  });
  it("refuses unexpected hosts, paths and methods", async () => {
    const handler = checkoutService(config);
    expect((await handler(new Request("https://other.test/buy"))).status).toBe(400);
    expect((await handler(new Request(`${config.origin}/unknown`))).status).toBe(404);
    expect((await handler(new Request(`${config.origin}/checkout`))).status).toBe(405);
  });
  it.each(["/webhook", "/api/stripe/webhook"])("webhook retries at %s do not expose tokens or duplicate delivery", async path => {
    const body = JSON.stringify({ livemode: false, type: "checkout.session.completed", data: { object: { id: "cs_test_purchase" } } });
    const t = Math.floor(now.getTime() / 1000), signature = crypto.createHmac("sha256", config.webhookSecret).update(`${t}.${body}`).digest("hex");
    const handler = checkoutService(config, { now, fetcher: async () => Response.json(purchase()) });
    for (let i = 0; i < 2; i++) {
      const response = await handler(new Request(`${config.origin}${path}`, { method: "POST", body, headers: { "stripe-signature": `t=${t},v1=${signature}` } }));
      expect(await response.json()).toEqual({ received: true });
    }
    expect((await handler(new Request(`${config.origin}${path}`, { method: "POST", body }))).status).toBe(400);
  });
});

describe("billing mode isolation", () => {
  const testEnv = { VECTORCTC_ISSUER_BASE_URL: config.origin, VECTORCTC_BILLING_MODE: "test",
    STRIPE_SECRET_KEY: "sk_test_fixture", STRIPE_WEBHOOK_SECRET: config.webhookSecret, VECTORCTC_LICENSE_PRIVATE_KEY: config.privateKey,
    VECTORCTC_TEST_LICENSE_PUBLIC_KEY: publicKeyPem, STRIPE_AUTOMATIC_TAX: "false",
    STRIPE_PRICE_PRO: config.prices.pro.month, STRIPE_PRICE_PRO_YEAR: config.prices.pro.year,
    STRIPE_PRICE_TEAM: config.prices.team.month, STRIPE_PRICE_TEAM_YEAR: config.prices.team.year };
  it("requires explicit billing mode, matching Stripe key mode, and the isolated test key", () => {
    expect(billingConfig(testEnv).livemode).toBe(false);
    expect(() => billingConfig({ ...testEnv, VECTORCTC_BILLING_MODE: "" })).toThrow(/BILLING_MODE/);
    expect(() => billingConfig({ ...testEnv, STRIPE_SECRET_KEY: "sk_live_fixture" })).toThrow(/Stripe key mode/);
    expect(() => billingConfig({ ...testEnv, VECTORCTC_TEST_LICENSE_PUBLIC_KEY: "" })).toThrow(/TEST_LICENSE_PUBLIC_KEY/);
    const other = crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(() => billingConfig({ ...testEnv, VECTORCTC_TEST_LICENSE_PUBLIC_KEY: other })).toThrow(/does not match/);
    const issued = purchaseLicense(billingConfig(testEnv), purchase(), now)!;
    expect(verifyLicense(issued.token, { publicKeyPem, now }).ok).toBe(true);
    expect(verifyLicense(issued.token, { now }).ok).toBe(false);
  });
  it("rejects mismatched Stripe modes on session, subscription and invoice", () => {
    const otherSession = purchase(); otherSession.livemode = true;
    const otherSub = purchase(); otherSub.subscription.livemode = true;
    const otherInvoice = purchase(); otherInvoice.subscription.latest_invoice.livemode = true;
    for (const p of [otherSession, otherSub, otherInvoice]) expect(purchaseLicense(config, p, now)).toBeNull();
    expect(purchaseLicense({ ...config, livemode: true }, purchase(), now)).toBeNull();
  });
  it("rejects test session IDs in live mode before Stripe is contacted", async () => {
    const handler = checkoutService({ ...config, livemode: true }, { fetcher: async () => { throw new Error("Must not contact Stripe"); }, now });
    expect((await handler(new Request(`${config.origin}/success?session_id=cs_test_purchase`))).status).toBe(409);
  });
  it("refuses mismatched Stripe Price mode", async () => {
    const handler = checkoutService(config, { fetcher: async () => Response.json({ livemode: true, active: true, currency: "usd", unit_amount: 2400, recurring: { interval: "month", interval_count: 1 } }) });
    expect((await handler(formRequest("/checkout", selection))).status).toBe(503);
  });
});

describe("production configuration", () => {
  it("cannot enable checkout with missing or incompatible signing configuration", () => {
    expect(() => billingConfig({})).toThrow();
    expect(() => billingConfig({ VECTORCTC_ISSUER_BASE_URL: config.origin, VECTORCTC_BILLING_MODE: "live", STRIPE_SECRET_KEY: "sk_live_fixture", VECTORCTC_LICENSE_PRIVATE_KEY: config.privateKey })).toThrow(/does not match/);
  });
  it("rejects malformed or issuer-less allowed-origin lists", () => {
    const base = { VECTORCTC_ISSUER_BASE_URL: config.origin, VECTORCTC_LICENSE_PRIVATE_KEY: config.privateKey };
    expect(() => billingConfig({ ...base, VECTORCTC_ALLOWED_ORIGINS: "https://vectorctc.com/path" })).toThrow(/HTTPS origin/);
    expect(() => billingConfig({ ...base, VECTORCTC_ALLOWED_ORIGINS: "http://vectorctc.com" })).toThrow(/HTTPS origin/);
    expect(() => billingConfig({ ...base, VECTORCTC_ALLOWED_ORIGINS: "https://vectorctc-billing-sandbox.tpoisa1.workers.dev" })).toThrow(/must include/);
  });
  it("keeps the deployment disabled until explicitly configured", async () => {
    expect((await worker.fetch(new Request(`${config.origin}/buy`), {})).status).toBe(503);
    expect((await worker.fetch(new Request(`${config.origin}/not-billing`), {})).status).toBe(404);
  });
});
