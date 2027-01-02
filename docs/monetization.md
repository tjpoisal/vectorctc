# VectorCTC Pro / Team — licensing and Stripe checkout

The Apache-2.0 Solo core stays free and unchanged. Paid tiers gate only features added for them.

| Tier | Approved subscription price (USD) | Unlocks |
|---|---|---|
| Solo | Free | The full local core, including codebase graph build, query, path, explain and MCP graph query tools. |
| Pro | $24/developer/month or $228/developer/year | `ctc pro insights` (trend analytics, text/JSON/CSV) plus graph blast-radius, diff and architecture-drift reports (CLI + MCP). |
| Team | $49/seat/month or $468/seat/year | Everything in Pro, plus multi-repository insights and graph aggregation. |

These prices reflect the approved offer; a published price does not imply that production checkout is available. Hosted synchronization, hosted dashboards and organization services are not included.

## For customers

Check <https://vectorctc.com> for current purchase availability. After a confirmed purchase, keep the private purchase page and key secure, then activate locally:

```bash
ctc license activate vctc1.…
ctc license status
ctc pro insights --days 90 --format csv
```

For CI or containers, use `VECTORCTC_LICENSE_KEY` in an appropriate secret store instead of persisting the key. `ctc license deactivate` removes the stored license from a machine; it does not cancel the subscription. Use the billing portal for cancellation.

A missing, expired or invalid key degrades to Solo and never blocks the free core. Offline keys are bearer credentials and cannot be revoked before expiry. The current checkout service issues keys through the verified paid period; renewal retrieval is available from the private purchase page after payment is confirmed. There is no automatic renewal email service.

## For operators

Follow [billing-launch.md](billing-launch.md) as the authoritative deployment and acceptance guide; do not deploy the historical `stripeIssuerHandler` or log licenses in webhook output. The current dedicated billing Worker validates Stripe prices, account mode, payment state, seat quantity, paid billing period and the signing environment before issuing a license. Use independently generated test signing keys, test Stripe credentials and the explicit isolated test public-key override for QA. Test-only keys must be rejected by ordinary installed clients. Keep existing live keys secure and do not silently rotate them.

Do not expose purchase links until the isolated sandbox tests, actual installed-client activation, billing portal, renewal retrieval, cancellation, tax configuration and release/rollback checks pass and production rollout is approved.
