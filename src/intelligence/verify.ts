import type {
  FlightPlanDocument,
  ReleaseRecord,
  VerificationEvidence,
  VerificationRequirement,
} from "./schemas.js";

export interface CompletionResult {
  complete: boolean;
  blockers: string[];
  passedChecks: string[];
  missingChecks: string[];
}

function latestFor(
  evidence: readonly VerificationEvidence[],
  taskId: string,
  checkId: string,
): VerificationEvidence | null {
  const matches = evidence
    .filter((item) => item.taskId === taskId && item.checkId === checkId)
    .sort((a, b) => (a.finishedAt ?? a.startedAt ?? a.id).localeCompare(b.finishedAt ?? b.startedAt ?? b.id));
  return matches.at(-1) ?? null;
}

function inconsistent(record: VerificationEvidence, check: VerificationRequirement): boolean {
  return Boolean(record.kind !== check.kind || (check.command && record.command !== check.command) ||
        (record.status === "passed" && (record.exitCode !== null && record.exitCode !== 0)));
}

export function evaluateCompletion(
  plan: FlightPlanDocument,
  taskId: string,
  evidence: readonly VerificationEvidence[],
): CompletionResult {
  const task = plan.tasks.find((item) => item.id === taskId);
  if (!task) {
    return { complete: false, blockers: [`Unknown task '${taskId}'.`], passedChecks: [], missingChecks: [] };
  }
  const blockers: string[] = [];
  const passedChecks: string[] = [];
  const missingChecks: string[] = [];
  const mandatory: VerificationRequirement[] = task.verification.filter((check) => check.mandatory);
  if (mandatory.length === 0) {
    blockers.push(`Task '${taskId}' has no mandatory verification requirement.`);
  }
  for (const check of mandatory) {
    const record = latestFor(evidence.filter(item => item.planId === plan.id), taskId, check.id);
    if (!record) {
      missingChecks.push(check.id);
      blockers.push(`Missing evidence for mandatory check '${check.id}' (${check.kind}).`);
      continue;
    }
    if (inconsistent(record, check)) {
      blockers.push("Inconsistent verification evidence for " + check.id);
      missingChecks.push(check.id);
      continue;
    }
    if (record.status === "passed") {
      passedChecks.push(check.id);
      continue;
    }
    missingChecks.push(check.id);
    blockers.push(`Mandatory check '${check.id}' is '${record.status}', not 'passed'.`);
  }
  return { complete: blockers.length === 0, blockers, passedChecks, missingChecks };
}

export interface ReleaseReadiness {
  record: ReleaseRecord;
  blockers: string[];
  tasksWithoutEvidence: string[];
}

export function evaluateReleaseReadiness(
  plan: FlightPlanDocument,
  evidence: readonly VerificationEvidence[],
  options: { id: string; version: string; now?: string },
): ReleaseReadiness {
  const blockers: string[] = [];
  const tasksWithoutEvidence: string[] = [];
  for (const task of plan.tasks) {
    if (task.status === "superseded") continue;
    if (task.status !== "completed") {
      blockers.push(`Task '${task.id}' is '${task.status}', not 'completed'.`);
      continue;
    }
    const completion = evaluateCompletion(plan, task.id, evidence);
    if (!completion.complete) {
      tasksWithoutEvidence.push(task.id);
      blockers.push(...completion.blockers);
    }
  }
  const criticalOpen = plan.tasks.filter((task) => task.risk === "critical" && task.status !== "completed" && task.status !== "superseded");
  for (const task of criticalOpen) blockers.push(`Critical-risk task '${task.id}' is unresolved.`);
  const now = options.now ?? new Date().toISOString();
  const record: ReleaseRecord = {
    id: options.id,
    version: options.version,
    status: blockers.length === 0 ? "ready" : "blocked",
    planId: plan.id,
    evidenceRefs: evidence.map((item) => item.id),
    blockers,
    createdAt: now,
  };
  return { record, blockers, tasksWithoutEvidence };
}

export function summarizeEvidence(evidence: readonly VerificationEvidence[]): Record<string, number> {
  const counts: Record<string, number> = {
    passed: 0,
    failed: 0,
    skipped: 0,
    unavailable: 0,
    inconclusive: 0,
  };
  for (const item of evidence) counts[item.status] = (counts[item.status] ?? 0) + 1;
  return counts;
}
