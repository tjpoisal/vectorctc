import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { dependencyErrors, schedule } from "./flightplan.js";
import { evaluateChange } from "./contract.js";
import { evaluateCompletion } from "./verify.js";
import { VerificationEvidenceSchema, FlightPlanDocumentSchema, type ChangeContract, type ExecutionTask, type FlightPlanDocument, type VerificationEvidence } from "./schemas.js";
import { checkContent, applyContentReviewed } from "../universal/check.js";

export interface AutopilotProposal { path: string; content: string }
export interface AutopilotContext {
  task: ExecutionTask;
  attempt: number;
  feedback: readonly string[];
}
export interface AutopilotAdapter {
  propose(context: AutopilotContext, signal: AbortSignal): Promise<readonly AutopilotProposal[]>;
}
export interface AutopilotVerifier {
  verify(task: ExecutionTask, signal: AbortSignal, binding: string): Promise<readonly VerificationEvidence[]>;
}
export interface AutopilotReport {
  status: "completed" | "blocked" | "paused";
  completed: string[];
  attempts: number;
  evidence: VerificationEvidence[];
  blockers: string[];
}
export interface AutopilotOptions {
  root: string;
  plan: FlightPlanDocument;
  adapter: AutopilotAdapter;
  verifier: AutopilotVerifier;
  maxAttempts: number;
  signal: AbortSignal;
  onCheckpoint?: (report: AutopilotReport) => void;
}

function contractFor(plan: FlightPlanDocument, task: ExecutionTask): ChangeContract {
  return { contractId: randomUUID(), planId: plan.id, taskId: task.id,
    allowedGlobs: task.scope.allowedGlobs, protectedGlobs: task.scope.protectedGlobs,
    allowedOperations: ["write"], approvalStatus: "approved", expiresAt: null,
    createdBy: "autopilot", createdAt: new Date().toISOString() };
}

function taskBlockers(task: ExecutionTask): string[] {
  const errors: string[] = [];
  if (!["granted", "none"].includes(task.approval)) errors.push("Approval missing: " + task.id);
  if (["critical", "high"].includes(task.risk)) errors.push("High-risk task requires manual execution: " + task.id);
  if (!task.verification.some(check => check.mandatory)) errors.push("Missing mandatory verification: " + task.id);
  if (!["proposed", "approved", "ready"].includes(task.status)) errors.push("Only fresh executable tasks are supported: " + task.id);
  if (new Set(task.verification.map(check => check.id)).size !== task.verification.length) errors.push("Duplicate check: " + task.id);
  return errors;
}

function validatePlan(plan: FlightPlanDocument): string[] {
  const errors = dependencyErrors(plan.tasks);
  if (!["approved", "active"].includes(plan.status)) errors.push("Flight plan must be approved.");
  for (const task of plan.tasks) errors.push(...taskBlockers(task));
  if (!plan.tasks.length) errors.push("Empty flight plan.");
  return errors;
}

function preflight(root: string, contract: ChangeContract, proposals: readonly AutopilotProposal[]): string[] {
  const errors: string[] = [];
  if (proposals.length !== 1) return ["Initial Autopilot supports exactly one proposed file per attempt."];
  for (const proposal of proposals) {
    const decision = evaluateChange({ root, contract, relativePath: proposal.path, operation: "write" });
    if (!decision.allowed) { errors.push(...decision.violations.map(item => item.code)); continue; }
    if (checkContent(root, proposal.path, proposal.content).exitCode !== 0) errors.push("Runway Gate rejected " + proposal.path);
  }
  return errors;
}

function acceptedWrite(write: {exitCode: number, written: boolean}): boolean {
  return write.exitCode === 0 && write.written;
}

async function executeTask(options: AutopilotOptions, plan: FlightPlanDocument, task: ExecutionTask, report: AutopilotReport): Promise<boolean> {
  const contract = contractFor(plan, task);
  let feedback: string[] = [];
  for (let attempt = 1; attempt <= options.maxAttempts; attempt++) {
    if (options.signal.aborted) return false;
    report.attempts++;
    const proposals = await options.adapter.propose({task: structuredClone(task), attempt, feedback: [...feedback]}, options.signal);
    if (options.signal.aborted) return false;
    feedback = preflight(options.root, contract, proposals);
    if (feedback.length) continue;
    const proposal = proposals[0]!;
    const write = await applyContentReviewed(options.root, proposal.path, proposal.content);
    if (!acceptedWrite(write)) {
      feedback = ["Runway Gate refused apply."];
      continue;
    }
    if (options.signal.aborted) return false;
    const target = path.resolve(options.root, proposal.path);
    const digest = () => createHash("sha256").update(fs.readFileSync(target)).digest("hex");
    const before = digest();
    const binding = randomUUID() + ":sha256:" + before;
    const evidence = await options.verifier.verify(structuredClone(task), options.signal, binding);
    if (digest() !== before) {
      report.blockers.push("File changed during verification: " + task.id);
      return false;
    }
    if (options.signal.aborted) return false;
    const current = evidence.map(item => VerificationEvidenceSchema.parse(item)).filter(item => item.planId === plan.id && item.taskId === task.id && item.references.includes(binding));
    report.evidence.push(...current);
    const result = evaluateCompletion(plan, task.id, current);
    if (result.complete) {
      report.completed.push(task.id);
      return true;
    }
    feedback = result.blockers;
    options.onCheckpoint?.(structuredClone(report));
  }
  report.blockers.push(...feedback);
  return false;
}

function validAttempts(count: number): boolean {
  return Number.isInteger(count) && count >= 1 && count <= 10;
}

export async function runAutopilot(options: AutopilotOptions): Promise<AutopilotReport> {
  const plan = FlightPlanDocumentSchema.parse(options.plan);
  const report: AutopilotReport = {status:"blocked", completed:[], attempts:0, evidence:[], blockers:validatePlan(plan)};
  if (!validAttempts(options.maxAttempts)) report.blockers.push("maxAttempts must be 1–10.");
  if (report.blockers.length) return report;
  for (const id of schedule(plan.tasks).order) {
    const task = plan.tasks.find(item => item.id === id)!;
    try {
      if (!await executeTask(options, plan, task, report)) {
        report.status = options.signal.aborted ? "paused" : "blocked";
        if (!report.blockers.length) report.blockers.push("Task interrupted: " + id);
        break;
      }
    } catch {
      report.blockers.push("Adapter or verifier failed: " + id);
      break;
    }
    options.onCheckpoint?.(structuredClone(report));
  }
  if (report.completed.length === plan.tasks.length) report.status = "completed";
  options.onCheckpoint?.(structuredClone(report));
  return report;
}
