import crypto from "node:crypto";
import { EMBEDDED_PUBLIC_KEY_PEM, PRODUCTION_LICENSE_PUBLIC_KEYS, issueLicense } from "../license/license.js";
import { verifyStripeSignature } from "./stripe-issuer.js";

type Tier = "pro" | "team";
type Interval = "month" | "year";
export interface BillingConfig {
  origin: string;
  /** Exact HTTPS origins this Worker may serve; defaults to [origin]. No wildcards. */
  allowedOrigins?: string[];
  /** Live and test Stripe resources must never be mixed. */
  livemode: boolean;
  stripeKey: string;
  webhookSecret: string;
  privateKey: string;
  prices: Record<Tier, Record<Interval, string>>;
  automaticTax: boolean;
  managedPayments?: boolean;
  portalConfiguration?: string;
}
export type StripeFetch = (url: string, init: RequestInit) => Promise<Response>;
export interface Subscription {
  id: string;
  livemode: boolean;
  status: string;
  customer: string;
  items: { data: Array<{ price: { id: string; recurring: { interval: string; interval_count: number } }; quantity: number; current_period_start: number; current_period_end: number }>; has_more?: boolean };
  latest_invoice: { id: string; livemode: boolean; status: string; customer: string };
}
export interface Purchase {
  id: string; livemode: boolean; mode: string; status: string; payment_status: string; customer: string;
  line_items: { data: Array<{ price: { id: string } }>; has_more?: boolean };
  subscription: Subscription;
}

export function billingConfig(env: NodeJS.ProcessEnv): BillingConfig {
  const get = (name: string) => { const value = env[name]?.trim(); if (!value) throw new Error(`Missing ${name}`); return value; };
  const parseOrigin = (value: string) => {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") throw new Error("Issuer URL must be an HTTPS origin");
    return parsed.origin;
  };
  const origin = parseOrigin(get("VECTORCTC_ISSUER_BASE_URL"));
  const allowedOrigins = [...new Set((env.VECTORCTC_ALLOWED_ORIGINS?.split(",") ?? [origin]).map(value => parseOrigin(value.trim())))];
  if (!allowedOrigins.length || !allowedOrigins.includes(origin)) throw new Error("VECTORCTC_ALLOWED_ORIGINS must include the issuer origin");
  const mode = get("VECTORCTC_BILLING_MODE");
  if (mode !== "live" && mode !== "test") throw new Error("VECTORCTC_BILLING_MODE must be live or test");
  const livemode = mode === "live";
  const stripeKey = get("STRIPE_SECRET_KEY");
  if (!new RegExp(`^(?:sk|rk)_${mode}_`).test(stripeKey)) throw new Error("Stripe key mode does not match billing mode");
  const privateKey = get("VECTORCTC_LICENSE_PRIVATE_KEY").replace(/\\n/g, "\n");
  const signer = crypto.createPrivateKey(privateKey);
  if (signer.asymmetricKeyType !== "ed25519") throw new Error("License signer must be Ed25519");
  const publicKey = crypto.createPublicKey(signer).export({ type: "spki", format: "der" });
  const toDer = (pem: string) => crypto.createPublicKey(pem).export({ type: "spki", format: "der" });
  if (livemode) {
    if (!publicKey.equals(toDer(EMBEDDED_PUBLIC_KEY_PEM))) throw new Error("Issuer key does not match the distributed CLI");
  } else {
    // Sandbox tokens must not verify with any public key accepted by production clients.
    if (PRODUCTION_LICENSE_PUBLIC_KEYS.some(pem => publicKey.equals(toDer(pem)))) throw new Error("Test billing requires an isolated signing key");
    const testPublicKey = get("VECTORCTC_TEST_LICENSE_PUBLIC_KEY").replace(/\\n/g, "\n");
    if (!publicKey.equals(toDer(testPublicKey))) throw new Error("Test issuer key does not match the test-only public key");
  }
  const tax = get("STRIPE_AUTOMATIC_TAX");
  if (tax !== "true" && tax !== "false") throw new Error("STRIPE_AUTOMATIC_TAX must be explicitly true or false");
  return { origin, allowedOrigins, livemode, stripeKey, webhookSecret: get("STRIPE_WEBHOOK_SECRET"), privateKey,
    prices: { pro: { month: get("STRIPE_PRICE_PRO"), year: get("STRIPE_PRICE_PRO_YEAR") }, team: { month: get("STRIPE_PRICE_TEAM"), year: get("STRIPE_PRICE_TEAM_YEAR") } },
    automaticTax: tax === "true", ...(env.STRIPE_MANAGED_PAYMENTS ? { managedPayments: env.STRIPE_MANAGED_PAYMENTS === "true" } : {}), ...(env.STRIPE_PORTAL_CONFIGURATION ? { portalConfiguration: env.STRIPE_PORTAL_CONFIGURATION } : {}) };
}

function priceTier(config: BillingConfig, id: string): Tier | null {
  for (const tier of ["pro", "team"] as const) if (Object.values(config.prices[tier]).includes(id)) return tier;
  return null;
}

/** Only call with an expanded Checkout Session retrieved directly from Stripe. */
export function purchaseLicense(config: BillingConfig, purchase: Purchase, now = new Date()) {
  if (purchase.livemode !== config.livemode || purchase.mode !== "subscription" || purchase.status !== "complete" || purchase.payment_status !== "paid") return null;
  const sub = purchase.subscription;
  if (!sub || sub.livemode !== config.livemode || sub.status !== "active" || !sub.id || !purchase.customer || sub.customer !== purchase.customer) return null;
  if (!sub.latest_invoice || sub.latest_invoice.livemode !== config.livemode || sub.latest_invoice.status !== "paid" || sub.latest_invoice.customer !== sub.customer) return null;
  if (purchase.line_items?.has_more || sub.items?.has_more || purchase.line_items?.data?.length !== 1 || sub.items?.data?.length !== 1) return null;
  const original = purchase.line_items.data[0], current = sub.items.data[0];
  if (!original?.price?.id || !current?.price?.id || !priceTier(config, original.price.id)) return null;
  const tier = priceTier(config, current.price.id), recurring = current.price.recurring;
  if (!tier || !recurring || (recurring.interval !== "month" && recurring.interval !== "year") || recurring.interval_count !== 1) return null;
  if (config.prices[tier][recurring.interval] !== current.price.id) return null;
  const seats = current.quantity, start = current.current_period_start, end = current.current_period_end;
  const seconds = Math.floor(now.getTime() / 1000);
  if (!Number.isSafeInteger(seats) || seats < 1 || seats > 1000 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (start > seconds || end <= seconds || end <= start || start < 1 || end - start > (recurring.interval === "month" ? 32 : 367) * 86400) return null;
  const ref = `${sub.id}:${end}`;
  return { tier, seats, expires: end, ref, token: issueLicense({ sub: sub.customer, tier, seats, iat: start, exp: end, ref }, config.privateKey) };
}

async function stripe(config: BillingConfig, path: string, fetcher: StripeFetch, params?: URLSearchParams, key?: string): Promise<any> {
  const response = await fetcher(`https://api.stripe.com/v1/${path}`, {
    method: params ? "POST" : "GET", headers: { Authorization: `Bearer ${config.stripeKey}`, "Stripe-Version": "2025-06-30.basil",
      ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}), ...(key ? { "Idempotency-Key": key } : {}) },
    ...(params ? { body: params.toString() } : {}), signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Billing provider returned ${response.status}`);
  return response.json();
}

export async function retrievePurchase(config: BillingConfig, id: string, fetcher: StripeFetch): Promise<Purchase | null> {
  if (!new RegExp(`^cs_${config.livemode ? "live" : "test"}_[A-Za-z0-9]+$`).test(id)) return null;
  const result = await stripe(config, `checkout/sessions/${encodeURIComponent(id)}?expand[]=line_items&expand[]=subscription.latest_invoice`, fetcher);
  return result?.id === id && result.livemode === config.livemode ? result as Purchase : null;
}

const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://checkout.stripe.com https://billing.stripe.com; base-uri 'none'; frame-ancestors 'none'" };
const plain = (body: string, status: number) => new Response(body, { status, headers });
const redirect = (location: string) => new Response(null, { status: 303, headers: { ...headers, location } });
const page = (title: string, body: string, status = 200) => new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><main style="font:17px system-ui;max-width:45rem;margin:3rem auto;padding:1rem">${body}</main></html>`, { status, headers: { ...headers, "content-type": "text/html; charset=utf-8" } });

export function purchasePage(tier: Tier): Response {
  return page("Buy VectorCTC", `<h1>VectorCTC ${tier === "pro" ? "Pro" : "Team"}</h1><p>Local trend insights, CSV export and graph analysis.${tier === "team" ? " Team adds multi-repository aggregation." : ""} Hosted synchronization and a hosted dashboard are not included.</p><form method="post" action="/checkout"><input type="hidden" name="tier" value="${tier}"><input type="hidden" name="request_id" value="${crypto.randomUUID()}"><label>Billing <select name="interval"><option value="month">Monthly: ${tier === "pro" ? "$24" : "$49 per seat"}</option><option value="year">Annual: ${tier === "pro" ? "$228" : "$468 per seat"}</option></select></label><p><label>Developer seats <input name="seats" type="number" min="1" max="1000" value="1" required></label></p><p>A recurring subscription. Cancel in the billing portal. Any configured tax is shown at Stripe Checkout. Your free local core continues to work.</p><button>Continue to Stripe Checkout</button></form>`);
}

async function readForm(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) throw new Error("Invalid form");
  const raw = await request.text();
  if (raw.length > 4096) throw new Error("Form too large");
  return new URLSearchParams(raw);
}

async function checkout(config: BillingConfig, request: Request, fetcher: StripeFetch, requestOrigin: string) {
  const form = await readForm(request), tier = form.get("tier"), interval = form.get("interval"), seats = form.get("seats") ?? "1", id = form.get("request_id");
  if ((tier !== "pro" && tier !== "team") || (interval !== "month" && interval !== "year") || !/^[1-9]\d{0,3}$/.test(seats) || Number(seats) > 1000 || !id || !/^[a-f0-9-]{36}$/.test(id)) return plain("Invalid checkout selection. Reload the purchase page.", 400);
  const price = await stripe(config, `prices/${encodeURIComponent(config.prices[tier][interval])}`, fetcher);
  const expectedAmount = tier === "pro" ? (interval === "month" ? 2400 : 22800) : (interval === "month" ? 4900 : 46800);
  if (price.livemode !== config.livemode || !price.active || price.currency !== "usd" || price.unit_amount !== expectedAmount || price.recurring?.interval !== interval || price.recurring?.interval_count !== 1) throw new Error("Configured price does not match the published offer");
  const params = new URLSearchParams({ mode: "subscription", "line_items[0][price]": config.prices[tier][interval], "line_items[0][quantity]": seats,
    success_url: `${requestOrigin}/success?session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${requestOrigin}/cancelled`,
    "subscription_data[metadata][tier]": tier, "metadata[tier]": tier, "automatic_tax[enabled]": String(config.automaticTax), "billing_address_collection": "required" });
  if (config.managedPayments !== undefined) params.set("managed_payments[enabled]", String(config.managedPayments));
  const result = await stripe(config, "checkout/sessions", fetcher, params, `vctc:${id}`);
  if (result.livemode !== config.livemode || typeof result.id !== "string" || !result.id.startsWith(config.livemode ? "cs_live_" : "cs_test_") || typeof result.url !== "string" || new URL(result.url).origin !== "https://checkout.stripe.com") throw new Error("Invalid checkout response");
  return redirect(result.url);
}

async function success(config: BillingConfig, id: string, fetcher: StripeFetch, now: Date) {
  const purchase = await retrievePurchase(config, id, fetcher), license = purchase && purchaseLicense(config, purchase, now);
  if (!license) return page("License unavailable", "<h1>License not available</h1><p>Your payment must be confirmed and subscription active. Reload if you just paid, or contact tim@deployunimatrix.com with your receipt.</p>", 409);
  return page("Your VectorCTC license", `<h1>VectorCTC ${license.tier === "pro" ? "Pro" : "Team"}</h1><pre style="white-space:pre-wrap;overflow-wrap:anywhere">ctc license activate ${license.token}</pre><p>Valid through ${new Date(license.expires * 1000).toISOString().slice(0, 10)}. Run <code>ctc license status</code> to check activation.</p><p>Bookmark this private purchase page to retrieve your current license after renewal. Keep both the link and key private. This service does not send automatic renewal emails. Offline keys remain usable until the paid period ends; cancellation stops renewal.</p><form action="/portal" method="post"><input type="hidden" name="session_id" value="${id}"><button>Manage billing or cancel</button></form>`);
}

async function portal(config: BillingConfig, request: Request, fetcher: StripeFetch, requestOrigin: string) {
  const form = await readForm(request), id = form.get("session_id") ?? "", purchase = await retrievePurchase(config, id, fetcher);
  if (!purchase || purchase.mode !== "subscription" || purchase.status !== "complete" || purchase.payment_status !== "paid" || !purchase.customer || typeof purchase.customer !== "string") return plain("Purchase not confirmed", 403);
  const params = new URLSearchParams({ customer: purchase.customer, return_url: `${requestOrigin}/success?session_id=${encodeURIComponent(id)}` });
  if (config.portalConfiguration) params.set("configuration", config.portalConfiguration);
  const result = await stripe(config, "billing_portal/sessions", fetcher, params);
  if (result.livemode !== config.livemode || typeof result.url !== "string" || new URL(result.url).origin !== "https://billing.stripe.com") throw new Error("Invalid portal response");
  return redirect(result.url);
}

async function webhook(config: BillingConfig, request: Request, fetcher: StripeFetch, now: Date) {
  const body = await request.text();
  if (body.length > 262144) return plain("Webhook too large", 413);
  if (!verifyStripeSignature(body, request.headers.get("stripe-signature"), config.webhookSecret, { now })) return plain("Invalid signature", 400);
  let event: { livemode?: boolean; type?: string; data?: { object?: { id?: string } } };
  try { event = JSON.parse(body); } catch { return plain("Invalid JSON", 400); }
  if (!event || event.livemode !== config.livemode) return plain("Invalid Stripe mode", 400);
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const purchase = await retrievePurchase(config, event.data?.object?.id ?? "", fetcher);
    if (purchase) purchaseLicense(config, purchase, now);
  }
  // No mutable entitlement cache, token logging, email or other repeatable side effect.
  // License retrieval rereads the current subscription on every visit, including after renewals.
  return Response.json({ received: true }, { headers });
}

export const BILLING_PATHS = new Set(["/buy", "/checkout", "/success", "/portal", "/cancelled", "/webhook", "/api/stripe/webhook"]);
export function checkoutService(config: BillingConfig, options: { fetcher?: StripeFetch; now?: Date } = {}) {
  const fetcher = options.fetcher ?? fetch;
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url), now = options.now ?? new Date();
    if (!BILLING_PATHS.has(url.pathname)) return plain("Not found", 404);
    if (!(config.allowedOrigins ?? [config.origin]).includes(url.origin)) return plain("Invalid host", 400);
    if (url.pathname === "/api/stripe/webhook") url.pathname = "/webhook";
    // Same-origin only: Origin must exactly match this request's own allowlisted
    // origin, so a form on one allowed host cannot post to another. Some browsers
    // and privacy modes strip or null Origin on same-origin form posts; accept
    // the browser-set Sec-Fetch-Site: same-origin as equivalent proof (a cross-site
    // form cannot forge it and sends cross-site instead).
    if (request.method === "POST" && url.pathname !== "/webhook"
      && request.headers.get("origin") !== url.origin
      && request.headers.get("sec-fetch-site") !== "same-origin") return plain("Invalid origin", 403);
    try {
      if (request.method === "GET" && url.pathname === "/buy") return purchasePage(url.searchParams.get("tier") === "team" ? "team" : "pro");
      if (request.method === "POST" && url.pathname === "/checkout") return await checkout(config, request, fetcher, url.origin);
      if (request.method === "GET" && url.pathname === "/success") return await success(config, url.searchParams.get("session_id") ?? "", fetcher, now);
      if (request.method === "POST" && url.pathname === "/portal") return await portal(config, request, fetcher, url.origin);
      if (request.method === "POST" && url.pathname === "/webhook") return await webhook(config, request, fetcher, now);
      if (request.method === "GET" && url.pathname === "/cancelled") return page("Checkout cancelled", "<h1>Checkout cancelled</h1><p>This page does not confirm a purchase. Your free core keeps working.</p><a href=\"/buy\">Return to plans</a>");
      return plain("Method not allowed", 405);
    } catch { return plain("Billing is temporarily unavailable. No purchase is confirmed here. Contact tim@deployunimatrix.com if you have a receipt.", 503); }
  };
}
