import path from "node:path";
import type { Command } from "commander";

import { activateLicense, deactivateLicense, licenseStatus, requireTier } from "../license/store.js";
import { proInsights, renderInsightsCsv, renderInsightsText } from "../pro/insights.js";
import type { CliHelpers } from "./v04.js";

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const int = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * Paid-tier commands. The Apache-2.0 Solo core is untouched: licensing
 * gates only the Pro/Team features added here (trend insights + CSV
 * export; multi-repo aggregation on Team). See docs/monetization.md.
 */
export function registerLicenseCommands(program: Command, helpers: CliHelpers): void {
  const license = program
    .command("license")
    .description("VectorCTC Pro/Team license: activate a key, check status, or remove it. The free Solo core needs no license.");

  license
    .command("activate")
    .description("Verify and store a license key (from your Stripe purchase page). Verified offline; nothing is sent anywhere.")
    .argument("<key>", "License key starting with vctc1.")
    .option("--json", "Print JSON")
    .action((key: string, opts: { json?: boolean }) => {
      try {
        const { file, claims } = activateLicense(key);
        if (opts.json) helpers.out(json({ tier: claims.tier, seats: claims.seats, subject: claims.sub, expires: new Date(claims.exp * 1000).toISOString(), file }));
        else helpers.out(`Activated VectorCTC ${claims.tier === "team" ? "Team" : "Pro"} (${claims.seats} seat(s), ${claims.sub}), expires ${new Date(claims.exp * 1000).toISOString().slice(0, 10)}.\nStored in ${file}\n`);
      } catch (error) {
        helpers.fail(error instanceof Error ? error.message : String(error));
      }
    });

  license
    .command("status")
    .description("Show the current tier. Missing/expired/invalid keys report Solo with the reason; the core gate is never blocked.")
    .option("--json", "Print JSON")
    .action((opts: { json?: boolean }) => {
      const status = licenseStatus();
      if (opts.json) {
        helpers.out(json({
          tier: status.tier,
          source: status.source,
          file: status.file,
          problem: status.problem,
          ...(status.claims
            ? { seats: status.claims.seats, subject: status.claims.sub, expires: new Date(status.claims.exp * 1000).toISOString() }
            : {}),
        }));
        return;
      }
      if (status.claims) {
        helpers.out(`VectorCTC ${status.tier === "team" ? "Team" : "Pro"} — ${status.claims.seats} seat(s), ${status.claims.sub}, expires ${new Date(status.claims.exp * 1000).toISOString().slice(0, 10)} (source: ${status.source}).\n`);
      } else if (status.problem) {
        helpers.out(`VectorCTC Solo (free core). Stored license problem: ${status.problem}\n`);
      } else {
        helpers.out("VectorCTC Solo (free core). No license activated. Buy Pro/Team at https://vectorctc.com, then: ctc license activate <key>\n");
      }
    });

  license
    .command("deactivate")
    .description("Remove the stored license key from this machine. Does not cancel your subscription.")
    .action(() => {
      const { file, removed } = deactivateLicense();
      helpers.out(removed ? `Removed ${file}. This machine is back on the free Solo tier.\n` : `No stored license at ${file}; nothing removed.\n`);
    });

  const pro = program
    .command("pro")
    .description("Paid-tier features (Pro/Team license). The free Solo core is unaffected.");

  pro
    .command("insights")
    .description("Pro: trend analytics over the findings log — by day/agent/rule, hold-rate trend, CSV export. Team: aggregate multiple repos.")
    .option("--repo <path...>", "Repos to include (more than one requires Team; default: this repo)")
    .option("--days <n>", "Window in days", "90")
    .option("--format <format>", "text, json or csv", "text")
    .action(function (this: Command, opts: { repo?: string[]; days?: string; format?: string }) {
      const roots = opts.repo && opts.repo.length > 0 ? opts.repo.map((item) => path.resolve(item)) : [helpers.root(this)];
      const required = roots.length > 1 ? "team" : "pro";
      const problem = requireTier(required, roots.length > 1 ? "Multi-repo Pro insights" : "Pro insights");
      if (problem) {
        helpers.fail(problem);
        return;
      }
      const insights = proInsights(roots, { days: int(opts.days, 90) });
      if (opts.format === "json") helpers.out(json(insights));
      else if (opts.format === "csv") helpers.out(renderInsightsCsv(insights));
      else if (opts.format === "text") helpers.out(renderInsightsText(insights));
      else helpers.fail(`Unknown --format '${opts.format}'. Use text, json or csv.`);
    });

  pro
    .command("checkout")
    .description("Print where to buy Pro/Team. Uses VECTORCTC_CHECKOUT_URL_PRO / VECTORCTC_CHECKOUT_URL_TEAM when set (Stripe Payment Links).")
    .argument("[tier]", "pro or team", "pro")
    .action((tier: string) => {
      if (tier !== "pro" && tier !== "team") {
        helpers.fail(`Unknown tier '${tier}'. Use pro or team.`);
        return;
      }
      const url = process.env[tier === "team" ? "VECTORCTC_CHECKOUT_URL_TEAM" : "VECTORCTC_CHECKOUT_URL_PRO"];
      if (url) helpers.out(`${url}\nAfter paying, run: ctc license activate <key from the success page>\n`);
      else helpers.out(`View VectorCTC ${tier === "team" ? "Team ($49/seat/month or $468/seat/year)" : "Pro ($24/developer/month or $228/developer/year)"} pricing and current purchase availability at https://vectorctc.com.\nAfter a confirmed purchase, run: ctc license activate <key from the success page>\n`);
    });
}
