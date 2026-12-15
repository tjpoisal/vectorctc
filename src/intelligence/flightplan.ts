import {
  FlightPlanDocumentSchema,
  TASK_TRANSITIONS,
  canTransition,
  type ExecutionTask,
  type ExecutionTaskStatus,
  type FlightPlanDocument,
  type VerificationEvidence,
} from "./schemas.js";
import { evaluateCompletion } from "./verify.js";

export interface FlightPlanSchedule {
  order: string[];
  waves: string[][];
  criticalPath: string[];
  totalEstimate: number;
}

export type CompileResult =
  | { ok: true; plan: FlightPlanDocument; schedule: FlightPlanSchedule }
  | { ok: false; errors: string[] };

export function dependencyErrors(tasks: readonly ExecutionTask[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) errors.push(`Duplicate task id '${task.id}'.`);
    ids.add(task.id);
  }
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (dep === task.id) errors.push(`Task '${task.id}' depends on itself.`);
      else if (!ids.has(dep)) errors.push(`Task '${task.id}' depends on missing task '${dep}'.`);
    }
  }
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const color = new Map<string, 0 | 1 | 2>();
  const reported = new Set<string>();
  const visit = (id: string, stack: string[]): void => {
    const state = color.get(id) ?? 0;
    if (state === 1) {
      const cycle = [...stack.slice(stack.indexOf(id)), id].join(" -> ");
      if (!reported.has(cycle)) {
        reported.add(cycle);
        errors.push(`Dependency cycle: ${cycle}.`);
      }
      return;
    }
    if (state === 2) return;
    color.set(id, 1);
    const task = byId.get(id);
    for (const dep of task?.dependsOn ?? []) {
      if (ids.has(dep)) visit(dep, [...stack, id]);
    }
    color.set(id, 2);
  };
  for (const task of tasks) visit(task.id, []);
  return errors;
}

function topoOrder(tasks: readonly ExecutionTask[]): string[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    indegree.set(task.id, task.dependsOn.filter((dep) => byId.has(dep)).length);
    for (const dep of task.dependsOn) {
      const list = dependents.get(dep) ?? [];
      list.push(task.id);
      dependents.set(dep, list);
    }
  }
  const queue = [...indegree.entries()]
    .filter(([, count]) => count === 0)
    .map(([id]) => id)
    .sort();
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined) break;
    order.push(id);
    for (const next of (dependents.get(id) ?? []).slice().sort()) {
      const remaining = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
    queue.sort();
  }
  return order;
}

export function schedule(tasks: readonly ExecutionTask[]): FlightPlanSchedule {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const order = topoOrder(tasks);
  const level = new Map<string, number>();
  const dist = new Map<string, number>();
  const previous = new Map<string, string | null>();
  for (const id of order) {
    const task = byId.get(id);
    if (!task) continue;
    let bestLevel = 1;
    let bestDist = task.estimate;
    let bestPrev: string | null = null;
    for (const dep of task.dependsOn) {
      bestLevel = Math.max(bestLevel, (level.get(dep) ?? 0) + 1);
      const candidate = (dist.get(dep) ?? 0) + task.estimate;
      if (candidate > bestDist) {
        bestDist = candidate;
        bestPrev = dep;
      }
    }
    level.set(id, bestLevel);
    dist.set(id, bestDist);
    previous.set(id, bestPrev);
  }
  let endId: string | null = null;
  let totalEstimate = 0;
  for (const [id, value] of dist.entries()) {
    if (value > totalEstimate) {
      totalEstimate = value;
      endId = id;
    }
  }
  const criticalPath: string[] = [];
  let cursor = endId;
  while (cursor) {
    criticalPath.unshift(cursor);
    cursor = previous.get(cursor) ?? null;
  }
  const waves: string[][] = [];
  for (const id of order) {
    const depth = level.get(id) ?? 1;
    while (waves.length < depth) waves.push([]);
    waves[depth - 1]?.push(id);
  }
  return { order, waves, criticalPath, totalEstimate };
}

export interface CompileInput {
  id: string;
  visionRef: string;
  blueprintRef: string;
  tasks: ExecutionTask[];
  status?: FlightPlanDocument["status"];
}

export function compileFlightPlan(input: CompileInput, now = new Date().toISOString()): CompileResult {
  const errors = dependencyErrors(input.tasks);
  for (const task of input.tasks) {
    if (task.scope.allowedGlobs.length === 0) errors.push(`Task '${task.id}' has no allowedGlobs.`);
    if (task.approval === "granted") errors.push(`Task '${task.id}' cannot start with approval 'granted'; use an approval record.`);
  }
  if (errors.length > 0) return { ok: false, errors };
  const parsed = FlightPlanDocumentSchema.safeParse({
    id: input.id,
    version: 1,
    visionRef: input.visionRef,
    blueprintRef: input.blueprintRef,
    status: input.status ?? "draft",
    tasks: input.tasks,
    createdAt: now,
    updatedAt: now,
  });
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "flightplan"}: ${issue.message}`) };
  }
  return { ok: true, plan: parsed.data, schedule: schedule(parsed.data.tasks) };
}

export function eligibleTasks(plan: FlightPlanDocument): ExecutionTask[] {
  const done = new Set(plan.tasks.filter((task) => task.status === "completed").map((task) => task.id));
  return plan.tasks.filter(
    (task) =>
      (task.status === "ready" || task.status === "approved") &&
      task.dependsOn.every((dep) => done.has(dep)),
  );
}

export function blockedTasks(plan: FlightPlanDocument): ExecutionTask[] {
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  return plan.tasks.filter((task) => {
    if (task.status !== "proposed" && task.status !== "ready" && task.status !== "approved") return false;
    return task.dependsOn.some((dep) => byId.get(dep)?.status !== "completed");
  });
}

export type TransitionResult =
  | { ok: true; plan: FlightPlanDocument }
  | { ok: false; errors: string[] };

export function transitionTask(
  plan: FlightPlanDocument,
  taskId: string,
  next: ExecutionTaskStatus,
  options: { evidence?: VerificationEvidence[]; now?: string } = {},
): TransitionResult {
  const task = plan.tasks.find((item) => item.id === taskId);
  if (!task) return { ok: false, errors: [`Unknown task '${taskId}'.`] };
  if (!canTransition(task.status, next)) {
    return { ok: false, errors: [`Cannot move '${taskId}' from '${task.status}' to '${next}'.`] };
  }
  if (next === "executing") {
    const byId = new Map(plan.tasks.map((item) => [item.id, item]));
    const unmet = task.dependsOn.filter((dep) => byId.get(dep)?.status !== "completed");
    if (unmet.length > 0) return { ok: false, errors: [`Task '${taskId}' is blocked by: ${unmet.join(", ")}.`] };
    if (task.approval === "required") return { ok: false, errors: [`Task '${taskId}' still needs approval.`] };
  }
  if (next === "completed") {
    const completion = evaluateCompletion(plan, taskId, options.evidence ?? []);
    if (!completion.complete) {
      return { ok: false, errors: completion.blockers.length > 0 ? completion.blockers : ["Verification evidence is incomplete."] };
    }
  }
  const now = options.now ?? new Date().toISOString();
  const tasks = plan.tasks.map((item) =>
    item.id === taskId
      ? { ...item, status: next, completedAt: next === "completed" ? now : next === "executing" ? null : item.completedAt }
      : item,
  );
  return { ok: true, plan: { ...plan, tasks, version: plan.version + 1, updatedAt: now } };
}

export function grantApproval(
  plan: FlightPlanDocument,
  taskId: string,
  now = new Date().toISOString(),
): TransitionResult {
  const task = plan.tasks.find((item) => item.id === taskId);
  if (!task) return { ok: false, errors: [`Unknown task '${taskId}'.`] };
  if (task.approval === "granted") return { ok: true, plan };
  const tasks = plan.tasks.map((item) => (item.id === taskId ? { ...item, approval: "granted" as const, status: "approved" as const } : item));
  return { ok: true, plan: { ...plan, tasks, version: plan.version + 1, updatedAt: now } };
}

export interface InvalidationResult {
  plan: FlightPlanDocument;
  affectedTaskIds: string[];
  invalidatedApprovals: string[];
  supersededEvidenceTaskIds: string[];
}

export function invalidateForRequirementChange(
  plan: FlightPlanDocument,
  changedRequirementIds: readonly string[],
  now = new Date().toISOString(),
): InvalidationResult {
  const changed = new Set(changedRequirementIds);
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const dependents = new Map<string, string[]>();
  for (const task of plan.tasks) {
    for (const dep of task.dependsOn) {
      const list = dependents.get(dep) ?? [];
      list.push(task.id);
      dependents.set(dep, list);
    }
  }
  const affected = new Set<string>();
  for (const task of plan.tasks) {
    if (task.requirementRefs.some((ref) => changed.has(ref))) affected.add(task.id);
  }
  const queue = [...affected];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined) continue;
    for (const dependent of dependents.get(id) ?? []) {
      if (!affected.has(dependent)) {
        affected.add(dependent);
        queue.push(dependent);
      }
    }
  }
  const invalidatedApprovals: string[] = [];
  const supersededEvidenceTaskIds: string[] = [];
  const tasks = plan.tasks.map((task) => {
    if (!affected.has(task.id)) return task;
    if (task.approval === "granted") invalidatedApprovals.push(task.id);
    if (task.evidenceRefs.length > 0) supersededEvidenceTaskIds.push(task.id);
    const reset: ExecutionTask = {
      ...task,
      status: "proposed",
      approval: "required",
      completedAt: null,
      evidenceRefs: [],
    };
    byId.set(task.id, reset);
    return reset;
  });
  return {
    plan: { ...plan, tasks, status: "draft", version: plan.version + 1, updatedAt: now },
    affectedTaskIds: [...affected].sort(),
    invalidatedApprovals: invalidatedApprovals.sort(),
    supersededEvidenceTaskIds: supersededEvidenceTaskIds.sort(),
  };
}

export const TRANSITIONS = TASK_TRANSITIONS;
