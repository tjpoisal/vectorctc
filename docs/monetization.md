# VectorCTC Pro / Team — licensing and Stripe checkout

The Apache-2.0 Solo core stays free and unchanged: gate, hooks, MCP,
policies, dashboard, report card and every feature already shipped need
no license and never phone home. Paid tiers gate only features added for
them:

| Tier | Price (planned) | Unlocks |
|---|---|---|
| Solo | Free | The full local core, forever — including the codebase graph: `ctc graph build|query|path|explain`, graph.html/report, MCP graph query tools. |
| Pro | $19/dev/mo | `ctc pro insights` (trend analytics, text/JSON/CSV) plus graph `blast-radius`, `diff` and architecture-`drift` reports (CLI + MCP). |
| Team | $39/seat/mo | Everything in Pro, plus multi-repo aggregation: `ctc pro insights --repo a b c` and `ctc graph build --repo a --repo b`. |

## For customers

1. Buy at <https://vectorctc.com> (Stripe Checkout). You land on a success
   page showing your license key.
2. Activate on each machine (verified offline, nothing is sent anywhere):

   ```bash
   ctc license activate vctc1.…
   ctc license status
   ctc pro insights --days 90 --format csv
   ```

3. CI/containers: set `VECTORCTC_LICENSE_KEY` instead of activating.
4. `ctc license deactivate` removes the key from a machine (it does not
   cancel the subscription — cancel in Stripe's customer portal / receipt
   link).

A missing, expired or invalid key degrades to Solo with a clear message.
It never blocks the core gate. Keys are bearer tokens: keep yours private.
Offline keys cannot be revoked before expiry, so keys are issued for a
bounded term (default 395 days) and reissued on renewal.

## For the operator (selling)

Pieces in this repo:

- `src/license/` — Ed25519-signed offline keys (`vctc1.…`). The CLI embeds
  only the public key (`EMBEDDED_PUBLIC_KEY_PEM`).
- `src/billing/stripe-issuer.ts` — `stripeIssuerHandler`, a fetch-style
  handler for Vercel/Cloudflare/Netlify (or wrap it in your own server):
  - `POST /webhook` — verifies the Stripe signature, issues a key on
    `checkout.session.completed` (paid) and `invoice.paid` (renewals),
    returns it in the response body for your logs.
  - `GET /success?session_id=cs_…` — re-reads the session from Stripe,
    confirms payment, shows the buyer their key. Point Checkout/Payment
    Link success URLs here.
  - `GET /cancelled` — no-charge page.
  - `createCheckoutSession()` — creates a subscription Checkout session
    with tier/seats metadata if you don't use Payment Links.
- `scripts/generate-license-keys.mjs` — mint a fresh signing pair if you
  rotate keys (then embed the new public key and ship a build before
  selling keys signed with the new private key).

### Environment (issuer deployment only — never in the CLI or repo)

| Variable | What |
|---|---|
| `STRIPE_SECRET_KEY` | Stripe secret key for the VectorCTC account. |
| `STRIPE_WEBHOOK_SECRET` | Signing secret of the `/webhook` endpoint in Stripe. |
| `STRIPE_PRICE_PRO` / `STRIPE_PRICE_TEAM` | Stripe Price ids for the $19 / $39 plans. |
| `VECTORCTC_LICENSE_PRIVATE_KEY` | Ed25519 private key PEM matching the embedded public key (`\n`-escaped is accepted). |
| `VECTORCTC_ISSUER_BASE_URL` | Public base URL of the deployed handler, e.g. `https://billing.vectorctc.com`. |
| `VECTORCTC_LICENSE_DAYS` | Optional key lifetime in days (default 395). |

Optional CLI-side: `VECTORCTC_CHECKOUT_URL_PRO` / `VECTORCTC_CHECKOUT_URL_TEAM`
(Stripe Payment Links printed by `ctc pro checkout`),
`VECTORCTC_LICENSE_FILE`, `VECTORCTC_LICENSE_PUBLIC_KEY` (key rotation).

### Go-live checklist (operator-only steps)

1. In Stripe: create the Pro and Team products/prices; copy the price ids.
2. Deploy `stripeIssuerHandler` with the env vars above. Keep the license
   private key in the platform's secret store only.
3. In Stripe: add a webhook endpoint at `<base>/webhook` for
   `checkout.session.completed` and `invoice.paid`; copy its signing secret.
4. Point the website's buy buttons at Checkout (or Payment Links with the
   success URL set to `<base>/success?session_id={CHECKOUT_SESSION_ID}`).
5. Test end-to-end in Stripe test mode: pay, land on `/success`, run
   `ctc license activate`, confirm `ctc license status` and
   `ctc pro insights` work, then refund the test payment.
6. Switch Stripe to live mode keys/prices and repeat one real purchase.

Renewals: `invoice.paid` issues a fresh key in the webhook response; until
an email step is wired, the success page is the delivery channel for the
first key and support reissues on renewal. Wire your transactional email
provider into the webhook branch to mail renewal keys automatically.
