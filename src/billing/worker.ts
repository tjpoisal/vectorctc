import { BILLING_PATHS, billingConfig, checkoutService } from "./checkout-service.js";

/** Dedicated Worker, routed only to BILLING_PATHS on the existing site. */
export default {
  async fetch(request: Request, env: NodeJS.ProcessEnv): Promise<Response> {
    if (!BILLING_PATHS.has(new URL(request.url).pathname)) return new Response("Not found", { status: 404 });
    try {
      if (env.VECTORCTC_BILLING_ENABLED !== "true") throw new Error("Billing is not enabled");
      return await checkoutService(billingConfig(env))(request);
    } catch {
      return new Response("Checkout is not configured. Contact tim@deployunimatrix.com.", {
        status: 503, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
    }
  },
};
