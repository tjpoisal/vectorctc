import type { ExecutionTask, ProjectVision } from "./schemas.js";
import { visionSignals } from "./discovery.js";
import type { TaskDraftOptions } from "./blueprint.js";

export interface MarketPlan {
  seo: string[];
  analytics: string[];
  integrations: string[];
  landingSections: string[];
  compliance: string[];
  tasks: ExecutionTask[];
}

export function generateMarketPlan(vision: ProjectVision, options: TaskDraftOptions = {}): MarketPlan {
  const signals = visionSignals(vision);
  const seo: string[] = [];
  const analytics: string[] = [];
  const integrations: string[] = [];
  const landingSections: string[] = [];
  const compliance: string[] = [];

  if (signals.ui) {
    seo.push("Unique title and meta description per public page.");
    seo.push("Canonical URLs, Open Graph, and a sitemap.");
    seo.push("Structured data only where the page content supports it.");
    analytics.push("Measure activation, retention, and conversion without collecting unnecessary personal data.");
    landingSections.push("Outcome", "How it works", "Proof", "Pricing", "FAQ", "Primary call to action");
  }
  if (signals.payments) {
    integrations.push("Payment provider webhooks with signature verification and retries.");
    compliance.push("Publish refund, tax, renewal, and cancellation terms before accepting payment.");
    landingSections.push("Pricing and plan comparison");
  }
  if (signals.personalData || signals.auth) {
    compliance.push("Publish a privacy notice, retention policy, and account deletion path.");
    analytics.push("Redact identifiers from analytics and logs.");
  }
  if (signals.auth) {
    landingSections.push("Trust and security summary");
  }
  if (signals.mobile) {
    integrations.push("App store metadata, signing, and release checklist.");
  }
  if (signals.ai) {
    compliance.push("Disclose model usage, data handling, and rate/usage limits.");
  }

  const allowedGlobs = options.allowedGlobs ?? ["src/**", "public/**"];
  const buildCommand = options.buildCommand ?? "npm run build";
  const typecheckCommand = options.typecheckCommand ?? "npx tsc --noEmit";
  const testCommand = options.testCommand ?? "npm test";
  const baseVerification: ExecutionTask["verification"] = [
    { id: "build", kind: "build", command: buildCommand, mandatory: true },
    { id: "typecheck", kind: "typecheck", command: typecheckCommand, mandatory: true },
    { id: "test", kind: "unit", command: testCommand, mandatory: true },
  ];
  const tasks: ExecutionTask[] = [];

  if (seo.length > 0) {
    tasks.push({
      id: "task-market-seo",
      objective: "Ship indexable metadata, sitemap, and canonical URLs for public pages.",
      requirementRefs: [],
      dependsOn: [],
      scope: { allowedGlobs, protectedGlobs: [] },
      integrations: [],
      deliverables: ["Metadata", "Sitemap", "Canonical URLs"],
      acceptanceCriteria: seo,
      verification: baseVerification,
      risk: "medium",
      approval: "required",
      rollback: "Remove the metadata routes and revert the affected pages.",
      status: "proposed",
      estimate: 2,
      evidenceRefs: [],
      completedAt: null,
    });
  }
  if (integrations.length > 0) {
    tasks.push({
      id: "task-market-integrations",
      objective: "Connect commercial integrations with verified callbacks and failure recovery.",
      requirementRefs: [],
      dependsOn: [],
      scope: { allowedGlobs, protectedGlobs: [] },
      integrations,
      deliverables: integrations,
      acceptanceCriteria: integrations,
      verification: baseVerification,
      risk: "high",
      approval: "required",
      rollback: "Disable the integration flag and replay failed callbacks from a queue.",
      status: "proposed",
      estimate: 3,
      evidenceRefs: [],
      completedAt: null,
    });
  }
  if (compliance.length > 0) {
    tasks.push({
      id: "task-market-compliance",
      objective: "Publish required legal and data-handling disclosures before launch.",
      requirementRefs: [],
      dependsOn: [],
      scope: { allowedGlobs: [...allowedGlobs, "docs/**"], protectedGlobs: [] },
      integrations: [],
      deliverables: compliance,
      acceptanceCriteria: compliance,
      verification: [...baseVerification, { id: "review", kind: "security", command: "npm run build", mandatory: true }],
      risk: "high",
      approval: "required",
      rollback: "Unpublish the affected pages and restore the previous notice.",
      status: "proposed",
      estimate: 2,
      evidenceRefs: [],
      completedAt: null,
    });
  }

  return { seo, analytics, integrations, landingSections, compliance, tasks };
}

export function marketToMarkdown(plan: MarketPlan): string {
  const lines: string[] = ["# Market plan", ""];
  for (const [heading, items] of [
    ["SEO", plan.seo],
    ["Analytics", plan.analytics],
    ["Integrations", plan.integrations],
    ["Landing sections", plan.landingSections],
    ["Compliance", plan.compliance],
  ] as const) {
    if (items.length === 0) continue;
    lines.push(`## ${heading}`, "");
    for (const item of items) lines.push(`- ${item}`);
    lines.push("");
  }
  if (plan.tasks.length > 0) {
    lines.push("## Tasks", "");
    for (const task of plan.tasks) lines.push(`- ${task.id}: ${task.objective}`);
    lines.push("");
  }
  return lines.join("\n");
}
