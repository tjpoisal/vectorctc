import {
  ApprovalRecordSchema,
  ArchitectureDecisionSchema,
  BlueprintDocumentSchema,
  ChangeContractSchema,
  DesignSpecSchema,
  FlightPlanDocumentSchema,
  ProjectVisionSchema,
  RiskSchema,
  VerificationEvidenceSchema,
  type ChangeContract,
  type ExecutionTask,
  type FlightPlanDocument,
  type VerificationEvidence,
  type VerificationStatus,
} from "../intelligence/schemas.js";
import {
  compileFlightPlan,
  invalidateForRequirementChange,
  type CompileResult,
  type FlightPlanSchedule,
  type InvalidationResult,
} from "../intelligence/flightplan.js";
import { evaluateCompletion, evaluateReleaseReadiness, type ReleaseReadiness } from "../intelligence/verify.js";
import {
  DEFAULT_PROTECTED_GLOBS,
  evaluateChange,
  shellWriteIndicators,
  type ChangeDecision,
  type MutatingOperation,
} from "../intelligence/contract.js";
import { IntelligenceStore, assertSafeSegment } from "../intelligence/store.js";
import { loadVision, runPipeline, type PipelineOptions, type PipelineFailure, type PipelineSuccess } from "../intelligence/pipeline.js";
import { verifyRegistry, type VerifyRegistryOptions, type VerifyRegistryResult } from "../intelligence/registry.js";
import { bundleToMarkdown, exportBundle, flightPlanToMarkdown, type PortableBundle } from "../intelligence/export.js";
import { architectureToMarkdown, blueprintToMarkdown } from "../intelligence/blueprint.js";
import { designToMarkdown } from "../intelligence/design.js";
import type { ZodTypeAny } from "zod";

import { matchesAny } from "../engine/match.js";

export interface StatusSummary {
  root: string;
  vision: { id: string; title: string; version: number } | null;
  blueprint: { id: string; nodes: number; edges: number } | null;
  flightPlan: { id: string; version: number; status: string; tasks: number } | null;
  activeContract: { contractId: string; taskId: string; approvalStatus: string } | null;
  evidence: { passed: number; failed: number; skipped: number; total: number };
  auditEvents: number;
}

export function loadFlightPlan(root: string): FlightPlanDocument | null {
  return new IntelligenceStore(root).load("flightplan", "active", FlightPlanDocumentSchema);
}

export function statusSummary(root: string): StatusSummary {
  const store = new IntelligenceStore(root);
  const vision = store.load("vision", "vision", ProjectVisionSchema) ?? store.list("vision", ProjectVisionSchema)[0] ?? null;
  const blueprint =
    store.load("blueprint", "blueprint", BlueprintDocumentSchema) ?? store.list("blueprint", BlueprintDocumentSchema)[0] ?? null;
  const plan = store.load("flightplan", "active", FlightPlanDocumentSchema);
  const contracts = store.list("contract", ChangeContractSchema).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const active = contracts.at(-1) ?? null;
  const evidence = store.list("evidence", VerificationEvidenceSchema);
  return {
    root,
    vision: vision ? { id: vision.id, title: vision.title, version: vision.version } : null,
    blueprint: blueprint ? { id: blueprint.id, nodes: blueprint.nodes.length, edges: blueprint.edges.length } : null,
    flightPlan: plan ? { id: plan.id, version: plan.version, status: plan.status, tasks: plan.tasks.length } : null,
    activeContract: active
      ? { contractId: active.contractId, taskId: active.taskId, approvalStatus: active.approvalStatus }
      : null,
    evidence: {
      passed: evidence.filter((item) => item.status === "passed").length,
      failed: evidence.filter((item) => item.status === "failed").length,
      skipped: evidence.filter((item) => item.status === "skipped").length,
      total: evidence.length,
    },
    auditEvents: store.auditTrail().length,
  };
}

export interface FlightPlanReport {
  plan: FlightPlanDocument | null;
  schedule: FlightPlanSchedule | { errors: string[] } | null;
  eligible: string[];
  blocked: string[];
  completion: Array<{ taskId: string; complete: boolean; blockers: string[] }>;
}

export function flightPlanReport(root: string): FlightPlanReport {
  const plan = loadFlightPlan(root);
  if (!plan) return { plan: null, schedule: null, eligible: [], blocked: [], completion: [] };
  const compiled = compileFlightPlan(
    { id: plan.id, visionRef: plan.visionRef, blueprintRef: plan.blueprintRef, tasks: plan.tasks, status: plan.status },
    plan.createdAt,
  );
  const evidence = new IntelligenceStore(root).list("evidence", VerificationEvidenceSchema);
  const done = new Set(plan.tasks.filter((task) => task.status === "completed").map((task) => task.id));
  return {
    plan,
    schedule: compiled.ok ? compiled.schedule : { errors: compiled.errors },
    eligible: plan.tasks
      .filter((task) => (task.status === "ready" || task.status === "approved") && task.dependsOn.every((dep) => done.has(dep)))
      .map((task) => task.id),
    blocked: plan.tasks
      .filter((task) => task.status === "blocked" || (task.dependsOn.length > 0 && !task.dependsOn.every((dep) => done.has(dep))))
      .map((task) => task.id),
    completion: plan.tasks.map((task) => {
      const result = evaluateCompletion(plan, task.id, evidence);
      return { taskId: task.id, complete: result.complete, blockers: result.blockers };
    }),
  };
}

export function persistFlightPlan(
  root: string,
  input: { id: string; visionRef: string; blueprintRef: string; tasks: ExecutionTask[]; status?: FlightPlanDocument["status"] },
): CompileResult {
  const compiled = compileFlightPlan(input);
  if (!compiled.ok) return compiled;
  const store = new IntelligenceStore(root);
  store.save("flightplan", "active", FlightPlanDocumentSchema, compiled.plan);
  store.recordAudit({
    actor: "vectorctc",
    action: "flightplan.compile",
    subject: compiled.plan.id,
    outcome: "allowed",
    detail: `version=${compiled.plan.version} tasks=${compiled.plan.tasks.length} critical=${compiled.schedule.criticalPath.join(">")}`,
  });
  return compiled;
}

export interface CreateContractInput {
  contractId: string;
  planId: string;
  taskId: string;
  allowedGlobs: string[];
  protectedGlobs?: string[];
  allowedOperations?: MutatingOperation[];
  expiresAt?: string | null;
  createdBy?: string;
}

export function createContract(root: string, input: CreateContractInput, now = new Date().toISOString()): ChangeContract {
  assertSafeSegment(input.contractId, "contractId");
  const contract = ChangeContractSchema.parse({
    contractId: input.contractId,
    planId: input.planId,
    taskId: input.taskId,
    allowedGlobs: input.allowedGlobs,
    protectedGlobs: input.protectedGlobs ?? [],
    allowedOperations: input.allowedOperations ?? ["write", "patch"],
    approvalStatus: "pending",
    expiresAt: input.expiresAt ?? null,
    createdBy: input.createdBy ?? "ctc",
    createdAt: now,
  });
  const store = new IntelligenceStore(root);
  store.save("contract", contract.contractId, ChangeContractSchema, contract);
  store.recordAudit({
    actor: "vectorctc",
    action: "contract.create",
    subject: contract.contractId,
    outcome: "recorded",
    detail: `task=${contract.taskId} scope=${contract.allowedGlobs.join(",")}`,
  });
  return contract;
}

export function approveContract(
  root: string,
  input: { contractId: string; approvedBy: string; note?: string },
  now = new Date().toISOString(),
): { ok: true; contract: ChangeContract } | { ok: false; error: string } {
  const store = new IntelligenceStore(root);
  const existing = store.load("contract", input.contractId, ChangeContractSchema);
  if (!existing) return { ok: false, error: `Unknown contract '${input.contractId}'.` };
  const contract: ChangeContract = { ...existing, approvalStatus: "approved" };
  store.save("contract", contract.contractId, ChangeContractSchema, contract);
  store.save(
    "approval",
    `approval-${contract.contractId}`,
    ApprovalRecordSchema,
    ApprovalRecordSchema.parse({
      id: `approval-${contract.contractId}`,
      subjectType: "change_contract",
      subjectId: contract.contractId,
      approvedBy: input.approvedBy,
      approvedAt: now,
      note: input.note ?? "",
    }),
  );
  store.recordAudit({
    actor: input.approvedBy,
    action: "contract.approve",
    subject: contract.contractId,
    outcome: "allowed",
    detail: input.note ?? "",
  });
  return { ok: true, contract };
}

export function activeContract(root: string): ChangeContract | null {
  const contracts = new IntelligenceStore(root).list("contract", ChangeContractSchema);
  const approved = contracts
    .filter((contract) => contract.approvalStatus === "approved")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return approved.at(-1) ?? null;
}

export interface GuardInput {
  relativePath: string;
  operation: MutatingOperation;
  contractId?: string;
  requireContract?: boolean;
}

export interface GuardResult {
  decision: ChangeDecision;
  contract: ChangeContract | null;
}

export function guardChange(root: string, input: GuardInput, now = new Date()): GuardResult {
  const store = new IntelligenceStore(root);
  const contract = input.contractId
    ? store.load("contract", input.contractId, ChangeContractSchema)
    : activeContract(root);
  if (!contract) {
    const protectedHit = matchesAny(input.relativePath, DEFAULT_PROTECTED_GLOBS);
    const violations: Array<{ code: string; message: string }> = [];
    if (protectedHit) violations.push({ code: "PROTECTED_PATH", message: `'${input.relativePath}' is protected by '${protectedHit}'.` });
    if (input.requireContract ?? true) {
      violations.push({ code: "NO_ACTIVE_CONTRACT", message: "No approved change contract is active. Approve a contract first." });
    }
    return {
      contract: null,
      decision: {
        allowed: violations.length === 0,
        operation: input.operation,
        relativePath: input.relativePath,
        resolvedPath: null,
        violations,
      },
    };
  }
  const decision = evaluateChange({ root, contract, relativePath: input.relativePath, operation: input.operation, now });
  return { contract, decision };
}

export interface EvidenceInput {
  planId: string;
  taskId: string;
  checkId: string;
  kind: VerificationEvidence["kind"];
  status: VerificationStatus;
  command?: string;
  exitCode?: number | null;
  outputSummary?: string;
  artifactHashes?: string[];
  references?: string[];
}

export function recordEvidence(
  root: string,
  input: EvidenceInput,
  now = new Date().toISOString(),
): { evidence: VerificationEvidence; complete: boolean; blockers: string[] } {
  const store = new IntelligenceStore(root);
  const evidence = VerificationEvidenceSchema.parse({
    id: `ev-${input.taskId}-${input.checkId}-${Date.now()}`,
    planId: input.planId,
    taskId: input.taskId,
    checkId: input.checkId,
    kind: input.kind,
    status: input.status,
    command: input.command ?? "",
    exitCode: input.exitCode ?? null,
    startedAt: now,
    finishedAt: now,
    artifactHashes: input.artifactHashes ?? [],
    outputSummary: input.outputSummary ?? "",
    references: input.references ?? [],
  });
  store.save("evidence", evidence.id, VerificationEvidenceSchema, evidence);
  store.recordAudit({
    actor: "vectorctc",
    action: "verification.record",
    subject: `${input.taskId}/${input.checkId}`,
    outcome: "recorded",
    detail: input.status,
  });
  const plan = store.load("flightplan", "active", FlightPlanDocumentSchema);
  if (!plan) return { evidence, complete: false, blockers: ["No active flight plan."] };
  const completion = evaluateCompletion(plan, input.taskId, [evidence]);
  return { evidence, complete: completion.complete, blockers: completion.blockers };
}

export function releaseReport(root: string, version: string): { readiness: ReleaseReadiness | null } {
  const store = new IntelligenceStore(root);
  const plan = loadFlightPlan(root);
  if (!plan) return { readiness: null };
  const evidence = store.list("evidence", VerificationEvidenceSchema);
  return { readiness: evaluateReleaseReadiness(plan, evidence, { id: `release-${version}`, version }) };
}

export { shellWriteIndicators };

export type DocumentKind = "vision" | "blueprint" | "design" | "architecture" | "risk";

const DOCUMENT_SCHEMAS = {
  vision: ProjectVisionSchema,
  blueprint: BlueprintDocumentSchema,
  design: DesignSpecSchema,
  architecture: ArchitectureDecisionSchema,
  risk: RiskSchema,
} as const;

export type SaveDocumentResult =
  | { ok: true; kind: DocumentKind; id: string; version: number }
  | { ok: false; errors: string[] };

export function saveDocument(root: string, kind: DocumentKind, data: unknown): SaveDocumentResult {
  const schema: ZodTypeAny = DOCUMENT_SCHEMAS[kind];
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || kind}: ${issue.message}`) };
  }
  const record = parsed.data as { id: string };
  const store = new IntelligenceStore(root);
  const saved = store.save(kind, record.id, schema, parsed.data);
  store.recordAudit({
    actor: "vectorctc",
    action: `${kind}.save`,
    subject: record.id,
    outcome: "recorded",
    detail: `version=${saved.version}`,
  });
  return { ok: true, kind, id: record.id, version: saved.version };
}

export type ReplanResult =
  | { ok: true; result: InvalidationResult }
  | { ok: false; errors: string[] };

export function replanForRequirements(root: string, requirementIds: string[]): ReplanResult {
  const store = new IntelligenceStore(root);
  const plan = store.load("flightplan", "active", FlightPlanDocumentSchema);
  if (!plan) return { ok: false, errors: ["No active flight plan to revise."] };
  const result = invalidateForRequirementChange(plan, requirementIds);
  store.save("flightplan", "active", FlightPlanDocumentSchema, result.plan);
  store.recordAudit({
    actor: "vectorctc",
    action: "flightplan.replan",
    subject: result.plan.id,
    outcome: "recorded",
    detail: `requirements=${requirementIds.join(",")} affected=${result.affectedTaskIds.join(",")}`,
  });
  return { ok: true, result };
}

export type CompileProjectResult = PipelineSuccess | PipelineFailure;

export function verifyDependencies(
  root: string,
  options: Pick<VerifyRegistryOptions, "ids" | "offline" | "concurrency" | "timeoutMs"> = {},
): Promise<VerifyRegistryResult> {
  return verifyRegistry(root, options);
}

export function compileProject(root: string, vision: unknown, options: PipelineOptions = {}): CompileProjectResult {
  const parsed = ProjectVisionSchema.safeParse(vision);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "vision"}: ${issue.message}`) };
  }
  return runPipeline(root, parsed.data, options);
}

export interface ProjectExport {
  bundle: PortableBundle;
  markdown: string;
}

export function intelligenceExport(root: string): ProjectExport {
  const bundle = exportBundle(root);
  return { bundle, markdown: bundleToMarkdown(bundle) };
}

export function projectMarkdown(root: string): string {
  const store = new IntelligenceStore(root);
  const vision = loadVision(root);
  const blueprint = store.load("blueprint", "blueprint", BlueprintDocumentSchema) ?? store.list("blueprint", BlueprintDocumentSchema)[0] ?? null;
  const plan = loadFlightPlan(root);
  const design = store.load("design", "design", DesignSpecSchema) ?? store.list("design", DesignSpecSchema)[0] ?? null;
  const decisions = store.list("architecture", ArchitectureDecisionSchema);
  const sections: string[] = [];
  if (vision) {
    sections.push(`# ${vision.title}`, "", vision.rawIdea, "", `Vision id: ${vision.id}`, "");
    if (vision.outcomes.length > 0) sections.push(`Outcomes: ${vision.outcomes.join("; ")}`, "");
  }
  if (decisions.length > 0) sections.push(architectureToMarkdown(decisions));
  if (blueprint) sections.push(blueprintToMarkdown(blueprint));
  if (design) sections.push(designToMarkdown(design));
  if (plan) sections.push(flightPlanToMarkdown(plan));
  return sections.join("\n");
}
