import { IntelligenceStore } from "./store.js";
import {
  ArchitectureDecisionSchema,
  BlueprintDocumentSchema,
  ChangeContractSchema,
  DesignSpecSchema,
  FlightPlanDocumentSchema,
  INTELLIGENCE_SCHEMA_VERSION,
  ProjectVisionSchema,
  ReleaseRecordSchema,
  RiskSchema,
  VerificationEvidenceSchema,
  type ArchitectureDecision,
  type AuditEvent,
  type BlueprintDocument,
  type ChangeContract,
  type DesignSpec,
  type FlightPlanDocument,
  type ProjectVision,
  type ReleaseRecord,
  type Risk,
  type VerificationEvidence,
} from "./schemas.js";
import { blueprintToMarkdown } from "./blueprint.js";

export interface PortableBundle {
  schemaVersion: number;
  generatedAt: string;
  vision: ProjectVision[];
  architecture: ArchitectureDecision[];
  blueprint: BlueprintDocument[];
  design: DesignSpec[];
  flightplans: FlightPlanDocument[];
  contracts: ChangeContract[];
  evidence: VerificationEvidence[];
  risks: Risk[];
  releases: ReleaseRecord[];
  audit: AuditEvent[];
}

export function exportBundle(root: string, now = new Date().toISOString()): PortableBundle {
  const store = new IntelligenceStore(root);
  return {
    schemaVersion: INTELLIGENCE_SCHEMA_VERSION,
    generatedAt: now,
    vision: store.list("vision", ProjectVisionSchema),
    architecture: store.list("architecture", ArchitectureDecisionSchema),
    blueprint: store.list("blueprint", BlueprintDocumentSchema),
    design: store.list("design", DesignSpecSchema),
    flightplans: store.list("flightplan", FlightPlanDocumentSchema),
    contracts: store.list("contract", ChangeContractSchema),
    evidence: store.list("evidence", VerificationEvidenceSchema),
    risks: store.list("risk", RiskSchema),
    releases: store.list("release", ReleaseRecordSchema),
    audit: store.auditTrail(),
  };
}

export function flightPlanToMarkdown(plan: FlightPlanDocument): string {
  const lines: string[] = [`# Flight plan ${plan.id}`, "", `Status: ${plan.status}`, `Vision: ${plan.visionRef}`, `Blueprint: ${plan.blueprintRef}`, ""];
  for (const task of plan.tasks) {
    lines.push(`## ${task.id}`, "", task.objective, "");
    lines.push(`Status: ${task.status} · Risk: ${task.risk} · Approval: ${task.approval}`);
    lines.push(`Scope: ${task.scope.allowedGlobs.join(", ")}`);
    if (task.dependsOn.length > 0) lines.push(`Depends on: ${task.dependsOn.join(", ")}`);
    if (task.acceptanceCriteria.length > 0) lines.push(`Acceptance: ${task.acceptanceCriteria.join("; ")}`);
    if (task.verification.length > 0) lines.push(`Verification: ${task.verification.map((check) => `${check.id}${check.mandatory ? " (mandatory)" : ""}`).join(", ")}`);
    lines.push("");
  }
  return lines.join("\n");
}

export function bundleToMarkdown(bundle: PortableBundle): string {
  const lines: string[] = [
    "# Vector CTC portable intelligence bundle",
    "",
    `Schema version: ${bundle.schemaVersion}`,
    `Generated: ${bundle.generatedAt}`,
    `Visions: ${bundle.vision.length} · Blueprints: ${bundle.blueprint.length} · Flight plans: ${bundle.flightplans.length} · Evidence: ${bundle.evidence.length}`,
    "",
  ];
  for (const vision of bundle.vision) {
    lines.push(`## Vision: ${vision.title}`, "", vision.rawIdea, "");
    if (vision.outcomes.length > 0) lines.push(`Outcomes: ${vision.outcomes.join("; ")}`, "");
    if (vision.requirements.length > 0) {
      lines.push("Requirements:");
      for (const requirement of vision.requirements) {
        lines.push(`- ${requirement.text} [${requirement.kind}/${requirement.priority}]`);
      }
      lines.push("");
    }
  }
  for (const blueprint of bundle.blueprint) lines.push(blueprintToMarkdown(blueprint), "");
  for (const plan of bundle.flightplans) lines.push(flightPlanToMarkdown(plan), "");
  for (const decision of bundle.architecture) {
    lines.push(`## Decision: ${decision.title}`, "", `Status: ${decision.status}`, "", decision.decision, "");
    if (decision.consequences) lines.push(`Consequences: ${decision.consequences}`, "");
  }
  if (bundle.evidence.length > 0) {
    lines.push("## Evidence", "");
    for (const evidence of bundle.evidence) {
      lines.push(`- ${evidence.taskId}/${evidence.checkId}: ${evidence.status}${evidence.command ? ` (${evidence.command})` : ""}`);
    }
    lines.push("");
  }
  if (bundle.releases.length > 0) {
    lines.push("## Releases", "");
    for (const release of bundle.releases) lines.push(`- ${release.version}: ${release.status}${release.blockers.length > 0 ? ` — ${release.blockers.join("; ")}` : ""}`);
    lines.push("");
  }
  return lines.join("\n");
}
