import { z } from "zod";

import { isSafeRegExp } from "../engine/safe-regex.js";

export const INTELLIGENCE_SCHEMA_VERSION = 1;

const IsoDateSchema = z.string().min(1);

const safePattern = z
  .string()
  .refine(isSafeRegExp, { message: "Rejected regular expression. Use a short pattern without nested quantifiers." });

export const RequirementKindSchema = z.enum([
  "confirmed",
  "assumption",
  "recommended",
  "unresolved",
  "optional",
]);

export const RequirementPrioritySchema = z.enum(["must", "should", "could"]);

export const RequirementSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  kind: RequirementKindSchema.default("unresolved"),
  priority: RequirementPrioritySchema.default("should"),
  source: z.string().default(""),
});

export const ProjectVisionSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive().default(1),
  title: z.string().min(1),
  rawIdea: z.string().default(""),
  audience: z.array(z.string()).default([]),
  outcomes: z.array(z.string()).default([]),
  requirements: z.array(RequirementSchema).default([]),
  preferredImplementation: z.string().default(""),
  contradictions: z.array(z.string()).default([]),
  omissions: z.array(z.string()).default([]),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});

export const TechnologySelectionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1),
  version: z.string().default(""),
  verified: z.boolean().default(false),
  license: z.string().default(""),
  notes: z.string().default(""),
  alternatives: z.array(z.string()).default([]),
});

export const ArchitectureDecisionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(["proposed", "accepted", "rejected", "superseded"]).default("proposed"),
  context: z.string().default(""),
  decision: z.string().min(1),
  consequences: z.string().default(""),
  alternatives: z.array(z.string()).default([]),
  technologies: z.array(TechnologySelectionSchema).default([]),
  supersedes: z.string().nullable().default(null),
});

export const BlueprintNodeStatusSchema = z.enum(["draft", "proposed", "approved", "rejected", "superseded"]);

export const BlueprintNodeSchema = z.object({
  id: z.string().min(1),
  view: z.string().min(1),
  kind: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().default(""),
  status: BlueprintNodeStatusSchema.default("draft"),
  dependencies: z.array(z.string()).default([]),
  evidence: z.array(z.string()).default([]),
  owner: z.string().default(""),
  acceptanceCriteria: z.array(z.string()).default([]),
  references: z.array(z.string()).default([]),
});

export const BlueprintEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  kind: z.enum(["depends_on", "implements", "verifies", "informs", "supersedes"]).default("depends_on"),
});

export const BlueprintDocumentSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive().default(1),
  visionRef: z.string().min(1),
  nodes: z.array(BlueprintNodeSchema).default([]),
  edges: z.array(BlueprintEdgeSchema).default([]),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});

export const DesignTokenSchema = z.object({
  name: z.string().min(1),
  category: z.enum(["typography", "color", "spacing", "elevation", "border", "motion", "component", "accessibility"]),
  value: z.string().min(1),
  notes: z.string().default(""),
});

export const DesignSpecSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive().default(1),
  visionRef: z.string().min(1),
  tokens: z.array(DesignTokenSchema).default([]),
  wireframes: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        viewport: z.enum(["mobile", "tablet", "desktop"]).default("desktop"),
        purpose: z.string().default(""),
        states: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});

export const ExecutionTaskStatusSchema = z.enum([
  "proposed",
  "awaiting_approval",
  "approved",
  "ready",
  "executing",
  "blocked",
  "verifying",
  "failed",
  "completed",
  "superseded",
]);

export const RiskLevelSchema = z.enum(["low", "medium", "high", "critical"]);

export const VerificationKindSchema = z.enum([
  "build",
  "typecheck",
  "lint",
  "unit",
  "integration",
  "e2e",
  "security",
  "dependency",
  "accessibility",
  "visual",
  "deployment",
]);

export const VerificationRequirementSchema = z.object({
  id: z.string().min(1),
  kind: VerificationKindSchema,
  command: z.string().min(1),
  mandatory: z.boolean().default(true),
});

export const TaskScopeSchema = z.object({
  allowedGlobs: z.array(z.string().min(1)).min(1),
  protectedGlobs: z.array(z.string()).default([]),
});

export const ExecutionTaskSchema = z.object({
  id: z.string().min(1),
  objective: z.string().min(1),
  requirementRefs: z.array(z.string()).default([]),
  dependsOn: z.array(z.string()).default([]),
  scope: TaskScopeSchema,
  integrations: z.array(z.string()).default([]),
  deliverables: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()).default([]),
  verification: z.array(VerificationRequirementSchema).default([]),
  risk: RiskLevelSchema.default("medium"),
  approval: z.enum(["none", "required", "granted"]).default("required"),
  rollback: z.string().default(""),
  status: ExecutionTaskStatusSchema.default("proposed"),
  estimate: z.number().positive().default(1),
  evidenceRefs: z.array(z.string()).default([]),
  completedAt: IsoDateSchema.nullable().default(null),
});

export const FlightPlanDocumentSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive().default(1),
  visionRef: z.string().min(1),
  blueprintRef: z.string().min(1),
  status: z.enum(["draft", "approved", "active", "superseded"]).default("draft"),
  tasks: z.array(ExecutionTaskSchema).default([]),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});

export const ChangeContractSchema = z.object({
  contractId: z.string().min(1),
  planId: z.string().min(1),
  taskId: z.string().min(1),
  allowedGlobs: z.array(z.string().min(1)).min(1),
  protectedGlobs: z.array(z.string()).default([]),
  allowedOperations: z.array(z.enum(["write", "patch", "delete"])).min(1).default(["write", "patch"]),
  approvalStatus: z.enum(["pending", "approved", "revoked"]).default("pending"),
  expiresAt: IsoDateSchema.nullable().default(null),
  createdBy: z.string().default("ctc"),
  createdAt: IsoDateSchema,
});

export const ApprovalRecordSchema = z.object({
  id: z.string().min(1),
  subjectType: z.enum(["task", "blueprint_node", "design", "change_contract", "release"]),
  subjectId: z.string().min(1),
  approvedBy: z.string().min(1),
  approvedAt: IsoDateSchema,
  note: z.string().default(""),
});

export const VerificationStatusSchema = z.enum([
  "passed",
  "failed",
  "skipped",
  "unavailable",
  "inconclusive",
]);

export const VerificationEvidenceSchema = z.object({
  id: z.string().min(1),
  planId: z.string().min(1),
  taskId: z.string().min(1),
  checkId: z.string().min(1),
  kind: VerificationKindSchema,
  status: VerificationStatusSchema,
  command: z.string().default(""),
  exitCode: z.number().int().nullable().default(null),
  startedAt: IsoDateSchema.nullable().default(null),
  finishedAt: IsoDateSchema.nullable().default(null),
  artifactHashes: z.array(z.string()).default([]),
  outputSummary: z.string().default(""),
  references: z.array(z.string()).default([]),
});

export const AuditEventSchema = z.object({
  id: z.string().min(1),
  ts: IsoDateSchema,
  actor: z.string().default("agent"),
  action: z.string().min(1),
  subject: z.string().default(""),
  outcome: z.enum(["allowed", "denied", "recorded", "failed"]).default("recorded"),
  detail: z.string().default(""),
});

export const RiskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  severity: RiskLevelSchema.default("medium"),
  status: z.enum(["open", "mitigated", "accepted", "closed"]).default("open"),
  owner: z.string().default(""),
  mitigation: z.string().default(""),
});

export const ReleaseRecordSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  status: z.enum(["blocked", "ready", "released"]).default("blocked"),
  planId: z.string().min(1),
  evidenceRefs: z.array(z.string()).default([]),
  blockers: z.array(z.string()).default([]),
  createdAt: IsoDateSchema,
});

export const InvariantSchema = z.object({
  id: z.string().min(1),
  text: z.string().default(""),
  forbiddenPattern: safePattern.optional(),
  requiredPattern: safePattern.optional(),
  inPaths: z.array(z.string()).optional(),
});

export const CanarySchema = z.object({
  id: z.string().min(1),
  description: z.string().default(""),
  targetFileGlob: z.string().min(1),
  requiredPattern: safePattern,
});

export const StoreEnvelopeSchema = z.object({
  schemaVersion: z.number().int().positive(),
  kind: z.string().min(1),
  id: z.string().min(1),
  version: z.number().int().positive().default(1),
  updatedAt: IsoDateSchema,
  data: z.unknown(),
});

export type Requirement = z.infer<typeof RequirementSchema>;
export type ProjectVision = z.infer<typeof ProjectVisionSchema>;
export type TechnologySelection = z.infer<typeof TechnologySelectionSchema>;
export type ArchitectureDecision = z.infer<typeof ArchitectureDecisionSchema>;
export type BlueprintNode = z.infer<typeof BlueprintNodeSchema>;
export type BlueprintEdge = z.infer<typeof BlueprintEdgeSchema>;
export type BlueprintDocument = z.infer<typeof BlueprintDocumentSchema>;
export type DesignToken = z.infer<typeof DesignTokenSchema>;
export type DesignSpec = z.infer<typeof DesignSpecSchema>;
export type ExecutionTaskStatus = z.infer<typeof ExecutionTaskStatusSchema>;
export type ExecutionTask = z.infer<typeof ExecutionTaskSchema>;
export type VerificationRequirement = z.infer<typeof VerificationRequirementSchema>;
export type VerificationKind = z.infer<typeof VerificationKindSchema>;
export type FlightPlanDocument = z.infer<typeof FlightPlanDocumentSchema>;
export type ChangeContract = z.infer<typeof ChangeContractSchema>;
export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>;
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;
export type VerificationEvidence = z.infer<typeof VerificationEvidenceSchema>;
export type AuditEvent = z.infer<typeof AuditEventSchema>;
export type Risk = z.infer<typeof RiskSchema>;
export type ReleaseRecord = z.infer<typeof ReleaseRecordSchema>;
export type StoreEnvelope = z.infer<typeof StoreEnvelopeSchema>;

export const TASK_TRANSITIONS: Readonly<Record<ExecutionTaskStatus, readonly ExecutionTaskStatus[]>> = {
  proposed: ["awaiting_approval", "superseded"],
  awaiting_approval: ["approved", "proposed", "superseded"],
  approved: ["ready", "awaiting_approval", "superseded"],
  ready: ["executing", "blocked", "superseded"],
  executing: ["verifying", "failed", "blocked"],
  verifying: ["completed", "failed"],
  failed: ["proposed", "blocked", "superseded"],
  blocked: ["ready", "proposed", "superseded"],
  completed: ["superseded"],
  superseded: [],
};

export function canTransition(from: ExecutionTaskStatus, to: ExecutionTaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}
