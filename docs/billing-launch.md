# VectorCTC purchase-to-license service

The production website currently serves static assets. This change supplies the missing billing Worker; a local pass is not a production launch. It preserves the free core and does not promise hosted sync, hosted dashboards or hosted organization controls.

## Approved offer

On December 27, 2026 the owner selected the existing Stripe catalog: Pro $24/developer/month or $228/developer/year; Team $49/developer/month or $468/developer/year. Pro includes the implemented local insights/CSV and paid graph commands. Team adds multi-repository aggregation. The buyer sees recurring billing, the actual annual total, developer-seat quantity and cancellation terms before leaving for Stripe. Any configured tax is calculated in Checkout.

## Endpoints

`GET /buy?tier=pro|team` presents the order form. `POST /checkout` validates the selection and current Stripe Price before redirecting to hosted Checkout. `GET /success?session_id=...` retrieves the session, subscription and latest invoice directly from Stripe, then issues an offline license through the current paid period. `POST /portal` opens Stripe's cancellation/billing portal for that confirmed purchase's customer. `GET /cancelled` confirms no payment outcome. Signed webhooks are accepted at `/webhook` and the existing `/api/stripe/webhook` URL.

Session links and license tokens are private bearer credentials. Responses use no-store and no-referrer, and do not load third-party resources. Support must not publish or log purchase URLs or license tokens. A canceled, unpaid, paused or past-due subscription cannot refresh its key. Already-issued offline keys expire at their recorded paid-period end; they cannot be revoked early, including after a refund. The free core continues to work after expiry.

Renewal retrieval is on demand: the buyer bookmarks their private success page and reopens it after renewal. Every retrieval reads current Stripe state. There is no automatic license-email service or local entitlement cache. Webhook replay has no mutable entitlement or email side effect, and webhook responses contain no license token. Do not advertise automatic email renewal delivery.

## Prepare and validate

Run `npm ci`, `npm run check`, then `node scripts/prepare-billing.mjs`. The last command produces `dist/billing-upload.json` containing the four compiled module bodies and a disabled Worker configuration. It includes approved live Price IDs, not secrets. Replace those with the sandbox's equivalent IDs during sandbox acceptance. Do not route the existing public website to the disabled bundle.

Use a dedicated Worker with `nodejs_compat`, main module `billing/worker.js`, and the three supporting modules in the upload artifact. Mount only `/buy`, `/checkout`, `/success`, `/portal`, `/cancelled`, `/webhook` and `/api/stripe/webhook`; preserve the existing static-site Worker, assets and unrelated bindings. Save current deployment/version and route metadata before a production change. Rollback removes the new billing routes and restores the old pricing assets; it does not cancel any Stripe subscriptions.

Required environment: explicit `VECTORCTC_BILLING_MODE=live|test`, `VECTORCTC_ISSUER_BASE_URL`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_PRO_YEAR`, `STRIPE_PRICE_TEAM`, `STRIPE_PRICE_TEAM_YEAR`, explicit `STRIPE_AUTOMATIC_TAX=true|false`, and `VECTORCTC_BILLING_ENABLED=true` only after acceptance. Optional `STRIPE_PORTAL_CONFIGURATION` selects a portal configuration that permits cancellation. Preserve the owner's existing tax choice; do not infer registration or turn on tax collection from a product tax code.

Bind `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `VECTORCTC_LICENSE_PRIVATE_KEY` through the deployment's secret store. Do not paste secret values into chat or commit them. Live billing requires a live Stripe key and the signing key must match the public key embedded in the distributed CLI. Test billing requires a test Stripe key, a separately generated signing pair that is not trusted by the distributed CLI (including legacy keys), and the matching public half in `VECTORCTC_TEST_LICENSE_PUBLIC_KEY`. Do not reuse the live or legacy signing private key in sandbox. Set `VECTORCTC_LICENSE_PUBLIC_KEY` to the test public key only for an isolated CLI QA process; normal installed clients must reject all sandbox keys. Do not publish or enable the sandbox until these isolation checks pass. Configuration refuses mismatched keys or Stripe modes, and fulfillment checks the mode of the Stripe resources. If the original private key is unavailable, prepare a new compatible client release/key rollover before accepting purchases. Never replace the public key silently or issue keys old clients cannot validate.

The existing live endpoint is `https://vectorctc.com/api/stripe/webhook`. Its December 27 audit showed checkout completion, subscription updates/deletion, invoice paid and invoice failure events enabled; preserve that URL. Live portal configuration `bpc_1UrSj40Hv2LJe9Jy9kfMvQvX` was created and verified with invoice history, payment-method changes and end-of-period cancellation enabled. Subscription plan/seat changes remain disabled. Configure the equivalent portal in the sandbox and verify its actual buyer flow before launch.

## Acceptance and launch

In the dedicated Vector CTC sandbox, exercise all four prices and Team quantities; declined/unconfirmed payment; repeated form submission; purchase → license → fresh CLI activation → purchased commands; renewal and renewed key retrieval; cancellation and expiry; provider errors; invalid webhook signatures and replay; wrong product/price/customer; secret-free errors and private response headers. Verify the buyer's annual total and monthly price against Stripe. Tests using a local key and mocked Stripe are component evidence, not a completed sandbox payment.

Enable billing and change public pricing buttons only after the matching signer, sandbox journey, portal, tax setting and rollback are verified. Buy links then point to `/buy?tier=pro` and `/buy?tier=team`; replace hosted-feature cards with the implemented local offer. Keep static assets and the core download path intact. Verify the deployed revision and actual buyer journey. Do not claim sales are live from catalog configuration, a prepared upload artifact or a passing component suite.

`src/billing/stripe-issuer.ts` is the historical helper and remains for source compatibility. Deploy `src/billing/worker.ts`, which uses the stricter `checkout-service.ts`; do not deploy the historical handler as the new purchase service.
