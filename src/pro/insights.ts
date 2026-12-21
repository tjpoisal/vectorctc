import { agentLabel } from "../telemetry/client.js";
import { pct, windowRecords } from "../insights/records.js";

/**
 * Pro insights (paid tier, new in this change): trend analytics over the
 * local findings log — decisions bucketed by day, hold-rate movement
 * between the first and second half of the window, and CSV export for
 * spreadsheets/BI. The free Solo report card (`ctc report-card`) is
 * unchanged. Multi-repo aggregation is the Team tier.
 */

export const PRO_INSIGHTS_PROTOCOL = "ctc.pro-insights.v1";

export interface InsightsBucket {
  day: string;
  decisions: number;
  held: number;
  cleared: number;
  observed: number;
  holdRate: number;
}

export interface ProInsights {
  protocol: typeof PRO_INSIGHTS_PROTOCOL;
  generatedAt: string;
  windowDays: number;
  repos: string[];
  decisions: number;
  held: number;
  holdRate: number;
  /** Hold rate of the second half of the window minus the first half; null when either half is empty. */
  holdRateDelta: number | null;
  byDay: InsightsBucket[];
  byAgent: Array<{ agent: string; model: string | null; decisions: number; held: number; holdRate: number }>;
  byRule: Array<{ code: string; rule: string; holds: number; files: number }>;
}

export function proInsights(roots: readonly string[], options: { days?: number; now?: Date } = {}): ProInsights {
  const now = options.now ?? new Date();
  const days = options.days ?? 90;
  const records = windowRecords(roots, { days, now });
  const buckets = new Map<string, InsightsBucket>();
  const agents = new Map<string, { agent: string; model: string | null; decisions: number; held: number }>();
  const rules = new Map<string, { rule: string; holds: number; files: Set<string> }>();
  let held = 0;
  for (const record of records) {
    const day = record.ts.slice(0, 10);
    const bucket = buckets.get(day) ?? { day, decisions: 0, held: 0, cleared: 0, observed: 0, holdRate: 0 };
    bucket.decisions += 1;
    if (record.decision === "held") { bucket.held += 1; held += 1; }
    else if (record.decision === "cleared") bucket.cleared += 1;
    else bucket.observed += 1;
    buckets.set(day, bucket);

    const agent = agentLabel(record);
    const model = record.model ?? null;
    const key = `${agent}\u0000${model ?? ""}`;
    const row = agents.get(key) ?? { agent, model, decisions: 0, held: 0 };
    row.decisions += 1;
    if (record.decision === "held") row.held += 1;
    agents.set(key, row);

    if (record.decision === "held") {
      for (const finding of record.findings) {
        if (finding.severity !== "block") continue;
        const entry = rules.get(finding.code) ?? { rule: finding.rule, holds: 0, files: new Set<string>() };
        entry.holds += 1;
        entry.files.add(`${record.repo}:${record.file}`);
        rules.set(finding.code, entry);
      }
    }
  }
  const byDay = [...buckets.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const bucket of byDay) bucket.holdRate = bucket.decisions ? bucket.held / bucket.decisions : 0;

  const midpoint = now.getTime() - (days * 86_400_000) / 2;
  const first = records.filter((r) => Date.parse(r.ts) < midpoint);
  const second = records.filter((r) => Date.parse(r.ts) >= midpoint);
  const rate = (rows: typeof records): number | null =>
    rows.length ? rows.filter((r) => r.decision === "held").length / rows.length : null;
  const firstRate = rate(first);
  const secondRate = rate(second);

  return {
    protocol: PRO_INSIGHTS_PROTOCOL,
    generatedAt: now.toISOString(),
    windowDays: days,
    repos: [...new Set(records.map((r) => r.repo))].sort(),
    decisions: records.length,
    held,
    holdRate: records.length ? held / records.length : 0,
    holdRateDelta: firstRate === null || secondRate === null ? null : secondRate - firstRate,
    byDay,
    byAgent: [...agents.values()]
      .map((row) => ({ ...row, holdRate: row.decisions ? row.held / row.decisions : 0 }))
      .sort((a, b) => b.decisions - a.decisions || a.agent.localeCompare(b.agent)),
    byRule: [...rules.entries()]
      .map(([code, value]) => ({ code, rule: value.rule, holds: value.holds, files: value.files.size }))
      .sort((a, b) => b.holds - a.holds || a.code.localeCompare(b.code)),
  };
}

export function renderInsightsText(insights: ProInsights): string {
  if (insights.decisions === 0) {
    return `No gate decisions in the last ${insights.windowDays} days (.ctc/findings.jsonl is empty or missing).\n`;
  }
  const lines = [
    `VectorCTC Pro insights — last ${insights.windowDays} days, ${insights.decisions} decisions, hold rate ${pct(insights.holdRate)}`,
  ];
  if (insights.holdRateDelta !== null) {
    const points = (insights.holdRateDelta * 100).toFixed(1);
    lines.push(`Hold-rate trend (second half vs first): ${insights.holdRateDelta <= 0 ? "" : "+"}${points} pts`);
  }
  lines.push("", "By day:");
  for (const bucket of insights.byDay) {
    lines.push(`  ${bucket.day}  decisions ${bucket.decisions}  held ${bucket.held}  cleared ${bucket.cleared}  observed ${bucket.observed}  hold rate ${pct(bucket.holdRate)}`);
  }
  lines.push("", "By agent:");
  for (const row of insights.byAgent) {
    lines.push(`  ${row.agent}${row.model ? ` · ${row.model}` : ""}  decisions ${row.decisions}  held ${row.held}  hold rate ${pct(row.holdRate)}`);
  }
  lines.push("", "Top held rules:");
  if (insights.byRule.length === 0) lines.push("  none");
  for (const row of insights.byRule.slice(0, 10)) {
    lines.push(`  ${row.code} ×${row.holds} across ${row.files} file(s)`);
  }
  return `${lines.join("\n")}\n`;
}

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function renderInsightsCsv(insights: ProInsights): string {
  const rows: string[] = ["section,key,decisions,held,cleared,observed,hold_rate"];
  for (const bucket of insights.byDay) {
    rows.push(["day", bucket.day, bucket.decisions, bucket.held, bucket.cleared, bucket.observed, bucket.holdRate.toFixed(4)].map(csvCell).join(","));
  }
  for (const row of insights.byAgent) {
    rows.push(["agent", row.model ? `${row.agent} (${row.model})` : row.agent, row.decisions, row.held, "", "", row.holdRate.toFixed(4)].map(csvCell).join(","));
  }
  for (const row of insights.byRule) {
    rows.push(["rule", row.code, "", row.holds, "", "", ""].map(csvCell).join(","));
  }
  return `${rows.join("\n")}\n`;
}
