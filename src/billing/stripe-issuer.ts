import crypto from "node:crypto";

import { issueLicense, type Tier } from "../license/license.js";

/**
 * Stripe → license issuer. Deploy `stripeIssuerHandler` behind any
 * fetch-style serverless runtime (Vercel/Cloudflare/Netlify) or call the
 * pure functions from your own server. See docs/monetization.md.
 *
 * Flow: buyer pays via Stripe Checkout (createCheckoutSession below, or a
 * Payment Link whose success URL points at this handler). Stripe redirects
 * to GET /success?session_id=cs_…; the handler re-reads the session from
 * Stripe, confirms payment, and shows the signed license key. Stripe also
 * POSTs /webhook; the handler verifies the signature and issues the same
 * key (returned in the response body for the operator's logs — customers
 * get their key from the success page, since webhook responses are not
 * shown to buyers).
 *
 * All secrets come from the environment. Nothing here runs in the CLI.
 */

export interface IssuerConfig {
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  licensePrivateKeyPem: string;
  /** Stripe Price ids per tier, e.g. { pro: "price_…", team: "price_…" }. */
  priceIds: Partial<Record<Exclude<Tier, "solo">, string>>;
  /** Public base URL of the deployed handler, for success/cancel URLs. */
  baseUrl: string;
  /** License lifetime in days. Default 395 (annual term + grace). */
  licenseDays?: number;
}

export function issuerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): IssuerConfig {
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Missing required environment variable ${name}. See docs/monetization.md.`);
    return value;
  };
  return {
    stripeSecretKey: required("STRIPE_SECRET_KEY"),
    stripeWebhookSecret: required("STRIPE_WEBHOOK_SECRET"),
    licensePrivateKeyPem: required("VECTORCTC_LICENSE_PRIVATE_KEY").replace(/\\n/g, "\n"),
    priceIds: {
      ...(env.STRIPE_PRICE_PRO ? { pro: env.STRIPE_PRICE_PRO } : {}),
      ...(env.STRIPE_PRICE_TEAM ? { team: env.STRIPE_PRICE_TEAM } : {}),
    },
    baseUrl: required("VECTORCTC_ISSUER_BASE_URL").replace(/\/$/, ""),
    ...(env.VECTORCTC_LICENSE_DAYS ? { licenseDays: Number.parseInt(env.VECTORCTC_LICENSE_DAYS, 10) } : {}),
  };
}

export function tierForPriceId(config: IssuerConfig, priceId: string | null | undefined): Exclude<Tier, "solo"> | null {
  if (!priceId) return null;
  if (config.priceIds.pro === priceId) return "pro";
  if (config.priceIds.team === priceId) return "team";
  return null;
}

/** Verify a Stripe webhook signature header (`t=…,v1=…`) over the raw body. */
export function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
  options: { now?: Date; toleranceSeconds?: number } = {},
): boolean {
  if (!signatureHeader) return false;
  let timestamp: string | null = null;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const [key, value] = part.split("=", 2);
    if (key?.trim() === "t") timestamp = value?.trim() ?? null;
    if (key?.trim() === "v1" && value) signatures.push(value.trim());
  }
  if (!timestamp || signatures.length === 0) return false;
  const age = Math.abs(Math.floor((options.now ?? new Date()).getTime() / 1000) - Number.parseInt(timestamp, 10));
  if (!Number.isFinite(age) || age > (options.toleranceSeconds ?? 300)) return false;
  const expected = crypto.createHmac("sha256", webhookSecret).update(`${timestamp}.${rawBody}`).digest();
  return signatures.some((signature) => {
    const given = Buffer.from(signature, "hex");
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

interface StripeObject {
  id?: string;
  payment_status?: string;
  customer?: string | { id?: string };
  customer_email?: string | null;
  customer_details?: { email?: string | null };
  metadata?: Record<string, string> | null;
  amount_total?: number;
  created?: number;
  lines?: { data?: Array<{ price?: { id?: string }; quantity?: number }> };
  line_items?: { data?: Array<{ price?: { id?: string }; quantity?: number }> };
}

export interface IssuedLicense {
  tier: Exclude<Tier, "solo">;
  seats: number;
  subject: string;
  ref: string;
  token: string;
}

function tierFromObject(config: IssuerConfig, object: StripeObject): { tier: Exclude<Tier, "solo">; seats: number } | null {
  const metaTier = object.metadata?.tier;
  const lines = object.line_items?.data ?? object.lines?.data ?? [];
  const lineTier = lines.map((line) => tierForPriceId(config, line.price?.id)).find(Boolean) ?? null;
  const tier = lineTier ?? (metaTier === "pro" || metaTier === "team" ? metaTier : null);
  if (!tier) return null;
  const quantity = lines.find((line) => tierForPriceId(config, line.price?.id) === tier)?.quantity;
  const metaSeats = Number.parseInt(object.metadata?.seats ?? "", 10);
  const seats = quantity && quantity >= 1 ? quantity : Number.isFinite(metaSeats) && metaSeats >= 1 ? metaSeats : 1;
  return { tier, seats };
}

function subjectFromObject(object: StripeObject): string {
  const email = object.customer_details?.email ?? object.customer_email;
  if (email) return email;
  if (typeof object.customer === "string") return object.customer;
  return object.customer?.id ?? "unknown";
}

export function issueForStripeObject(
  config: IssuerConfig,
  object: StripeObject,
  options: { now?: Date } = {},
): IssuedLicense | null {
  const resolved = tierFromObject(config, object);
  if (!resolved || !object.id) return null;
  const now = options.now ?? new Date();
  const iat = object.created && object.created > 0 ? object.created : Math.floor(now.getTime() / 1000);
  const days = config.licenseDays && config.licenseDays > 0 ? config.licenseDays : 395;
  const subject = subjectFromObject(object);
  const token = issueLicense(
    { sub: subject, tier: resolved.tier, seats: resolved.seats, iat, exp: iat + days * 86_400, ref: object.id },
    config.licensePrivateKeyPem,
  );
  return { tier: resolved.tier, seats: resolved.seats, subject, ref: object.id, token };
}

/**
 * Handle a verified Stripe webhook event. Issues on
 * checkout.session.completed (paid) and invoice.paid (renewals).
 * Returns null for events that should not issue a key.
 */
export function handleStripeEvent(
  config: IssuerConfig,
  event: { type?: string; data?: { object?: StripeObject } },
  options: { now?: Date } = {},
): IssuedLicense | null {
  const object = event.data?.object;
  if (!object) return null;
  if (event.type === "checkout.session.completed") {
    if (object.payment_status && object.payment_status !== "paid" && object.payment_status !== "no_payment_required") return null;
    return issueForStripeObject(config, object, options);
  }
  if (event.type === "invoice.paid") return issueForStripeObject(config, object, options);
  return null;
}

type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

/** Create a Stripe Checkout session for a tier. Returns the hosted checkout URL. */
export async function createCheckoutSession(
  config: IssuerConfig,
  tier: Exclude<Tier, "solo">,
  options: { seats?: number; email?: string; fetchFn?: FetchFn } = {},
): Promise<{ id: string; url: string }> {
  const priceId = config.priceIds[tier];
  if (!priceId) throw new Error(`No Stripe price configured for ${tier}. Set STRIPE_PRICE_${tier.toUpperCase()}.`);
  const seats = options.seats && options.seats >= 1 ? Math.floor(options.seats) : 1;
  const params = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": String(seats),
    success_url: `${config.baseUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.baseUrl}/cancelled`,
    "metadata[tier]": tier,
    "metadata[seats]": String(seats),
    "subscription_data[metadata][tier]": tier,
    "subscription_data[metadata][seats]": String(seats),
  });
  if (options.email) params.set("customer_email", options.email);
  const fetchFn = options.fetchFn ?? (globalThis.fetch as unknown as FetchFn);
  const response = await fetchFn("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.stripeSecretKey}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });
  if (!response.ok) throw new Error(`Stripe checkout session failed (${response.status}): ${await response.text()}`);
  const session = (await response.json()) as { id?: string; url?: string };
  if (!session.id || !session.url) throw new Error("Stripe checkout session response had no id/url.");
  return { id: session.id, url: session.url };
}

/** Re-read a checkout session from Stripe and issue its license when paid. */
export async function licenseForCheckoutSession(
  config: IssuerConfig,
  sessionId: string,
  options: { fetchFn?: FetchFn; now?: Date } = {},
): Promise<IssuedLicense | null> {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return null;
  const fetchFn = options.fetchFn ?? (globalThis.fetch as unknown as FetchFn);
  const response = await fetchFn(
    `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=line_items`,
    { method: "GET", headers: { authorization: `Bearer ${config.stripeSecretKey}` } },
  );
  if (!response.ok) return null;
  const session = (await response.json()) as StripeObject;
  if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") return null;
  return issueForStripeObject(config, session, options);
}

const html = (title: string, body: string): Response =>
  new Response(`<!doctype html><title>${title}</title><main style="font-family:system-ui;max-width:42rem;margin:3rem auto;padding:0 1rem">${body}</main>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });

/**
 * Fetch-style handler: POST /webhook, GET /success?session_id=…, GET /cancelled.
 * Deploy it as-is on Vercel/Cloudflare/Netlify, or wrap it in your server.
 */
export function stripeIssuerHandler(config: IssuerConfig, options: { fetchFn?: FetchFn } = {}): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname.endsWith("/webhook")) {
      const rawBody = await request.text();
      if (!verifyStripeSignature(rawBody, request.headers.get("stripe-signature"), config.stripeWebhookSecret)) {
        return new Response("Invalid signature", { status: 400 });
      }
      let event: { type?: string; data?: { object?: StripeObject } };
      try {
        event = JSON.parse(rawBody) as typeof event;
      } catch {
        return new Response("Invalid JSON", { status: 400 });
      }
      const issued = handleStripeEvent(config, event);
      return Response.json({ received: true, issued: issued ? { tier: issued.tier, ref: issued.ref, token: issued.token } : null });
    }
    if (request.method === "GET" && url.pathname.endsWith("/success")) {
      const sessionId = url.searchParams.get("session_id") ?? "";
      const issued = await licenseForCheckoutSession(config, sessionId, options);
      if (!issued) {
        return html("VectorCTC — payment not confirmed", "<h1>Payment not confirmed yet</h1><p>If you just paid, wait a few seconds and reload this page. If it persists, contact support with your Stripe receipt.</p>");
      }
      return html(
        "VectorCTC — your license key",
        `<h1>You're on VectorCTC ${issued.tier === "team" ? "Team" : "Pro"}</h1>` +
          `<p>Activate on each machine:</p><pre>ctc license activate ${issued.token}</pre>` +
          `<p>Keep this key private — it is a bearer token for ${issued.seats} seat(s). Check status any time with <code>ctc license status</code>.</p>`,
      );
    }
    if (request.method === "GET" && url.pathname.endsWith("/cancelled")) {
      return html("VectorCTC — checkout cancelled", "<h1>Checkout cancelled</h1><p>No charge was made. The free Solo core keeps working.</p>");
    }
    return new Response("Not found", { status: 404 });
  };
}
