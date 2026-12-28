#!/usr/bin/env node
/* global console, process */
import fs from "node:fs";
import path from "node:path";

// Run npm run build first. This artifact contains no environment secrets.
const output = path.resolve(process.argv[2] ?? "dist/billing-upload.json");
const modules = ["billing/worker.js", "billing/checkout-service.js", "billing/stripe-issuer.js", "license/license.js"];
const files = modules.map(name => ({ name, contentType: "application/javascript+module", content: fs.readFileSync(path.join("dist", name), "utf8") }));
const metadata = {
  main_module: "billing/worker.js", compatibility_date: "2026-11-01", compatibility_flags: ["nodejs_compat"],
  bindings: [
    { type: "plain_text", name: "VECTORCTC_BILLING_ENABLED", text: "false" },
    { type: "plain_text", name: "VECTORCTC_BILLING_MODE", text: "live" },
    { type: "plain_text", name: "VECTORCTC_ISSUER_BASE_URL", text: "https://vectorctc.com" },
    { type: "plain_text", name: "VECTORCTC_ALLOWED_ORIGINS", text: "https://vectorctc.com" },
    { type: "plain_text", name: "STRIPE_PRICE_PRO", text: "price_1Uh2zs0Hv2LJe9Jyn2grmbDP" },
    { type: "plain_text", name: "STRIPE_PRICE_PRO_YEAR", text: "price_1UhD1A0Hv2LJe9Jyt1rVsWHL" },
    { type: "plain_text", name: "STRIPE_PRICE_TEAM", text: "price_1Uh2zz0Hv2LJe9JyEn18mfEP" },
    { type: "plain_text", name: "STRIPE_PRICE_TEAM_YEAR", text: "price_1UhD1G0Hv2LJe9JyUfI47CJr" },
    { type: "plain_text", name: "STRIPE_PORTAL_CONFIGURATION", text: "bpc_1UrSj40Hv2LJe9Jy9kfMvQvX" },
  ],
};
fs.writeFileSync(output, `${JSON.stringify({ metadata, modules: files }, null, 2)}\n`, { mode: 0o600 });
console.log(`Prepared ${files.length} Worker modules in ${output}. Billing remains disabled; no secrets included.`);
