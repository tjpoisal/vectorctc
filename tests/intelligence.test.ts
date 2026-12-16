import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  ChangeContractSchema,
  ConcurrentWriteError,
  IntelligenceStore,
  ProjectVisionSchema,
  SecretStorageError,
  StorePathError,
  compileFlightPlan,
  evaluateChange,
  evaluateCompletion,
  evaluateReleaseReadiness,
  grantApproval,
  invalidateForRequirementChange,
  migrateEnvelope,
  resolveInside,
  schedule,
  shellWriteIndicators,
  summarizeEvidence,
  transitionTask,
  type ChangeContract,
  type ExecutionTask,
  type FlightPlanDocument,
  type VerificationEvidence,
} from "../src/intelligence/index.js";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ctc-intel-"));
}

function vision(id = "vision-1") {
  const now = new Date().toISOString();
  return ProjectVisionSchema.parse({
    id,
    title: "Payments dashboard",
    rawIdea: "Give operators a read-only view of settlements.",
    createdAt: now,
    updatedAt: now,
    requirements: [
      { id: "req-1", text: "Show settlements", kind: "confirmed", priority: "must" },
      { id: "req-2", text: "Read-only access", kind: "confirmed", priority: "must" },
    ],
  });
}

function task(overrides: Partial<ExecutionTask> & Pick<ExecutionTask, "id">): ExecutionTask {
  return {
    id: overrides.id,
    objective: overrides.objective ?? `Implement ${overrides.id}`,
    requirementRefs: overrides.requirementRefs ?? ["req-1"],
    dependsOn: overrides.dependsOn ?? [],
    scope: overrides.scope ?? { allowedGlobs: ["src/**"], protectedGlobs: [] },
    integrations: overrides.integrations ?? [],
    deliverables: overrides.deliverables ?? [],
    acceptanceCriteria: overrides.acceptanceCriteria ?? [],
    verification:
      overrides.verification ?? [{ id: `${overrides.id}-test`, kind: "unit", command: "npm test", mandatory: true }],
    risk: overrides.risk ?? "medium",
    approval: overrides.approval ?? "required",
    rollback: overrides.rollback ?? "",
    status: overrides.status ?? "proposed",
    estimate: overrides.estimate ?? 1,
    evidenceRefs: overrides.evidenceRefs ?? [],
    completedAt: overrides.completedAt ?? null,
  };
}

function evidence(plan: FlightPlanDocument, taskId: string, status: VerificationEvidence["status"]): VerificationEvidence {
  const owner = plan.tasks.find((item) => item.id === taskId);
  const check = owner?.verification[0];
  return {
    id: `ev-${randomUUID()}`,
    planId: plan.id,
    taskId,
    checkId: check?.id ?? `${taskId}-test`,
    kind: check?.kind ?? "unit",
    status,
    command: check?.command ?? "npm test",
    exitCode: status === "passed" ? 0 : 1,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    artifactHashes: [],
    outputSummary: status,
    references: [],
  };
}

function plan(): FlightPlanDocument {
  const compiled = compileFlightPlan({
    id: "plan-1",
    visionRef: "vision-1",
    blueprintRef: "blueprint-1",
    tasks: [
      task({ id: "a", requirementRefs: ["req-1"], estimate: 2 }),
      task({ id: "b", requirementRefs: ["req-1"], dependsOn: ["a"], estimate: 3 }),
      task({ id: "c", requirementRefs: ["req-2"], dependsOn: ["a"], estimate: 1 }),
    ],
  });
  if (!compiled.ok) throw new Error(compiled.errors.join("; "));
  return compiled.plan;
}

function contract(overrides: Partial<ChangeContract> = {}): ChangeContract {
  return ChangeContractSchema.parse({
    contractId: "contract-1",
    planId: "plan-1",
    taskId: "a",
    allowedGlobs: ["src/**"],
    protectedGlobs: [],
    allowedOperations: ["write", "patch"],
    approvalStatus: "approved",
    expiresAt: null,
    createdBy: "ctc",
    createdAt: new Date().toISOString(),
    ...overrides,
  });
}

describe("intelligence store", () => {
  it("round-trips a versioned vision document", () => {
    const root = tempRoot();
    const store = new IntelligenceStore(root);
    const saved = store.save("vision", "vision-1", ProjectVisionSchema, vision());
    expect(saved.version).toBe(1);
    expect(saved.schemaVersion).toBe(1);
    expect(store.load("vision", "vision-1", ProjectVisionSchema)?.title).toBe("Payments dashboard");
    expect(fs.existsSync(path.join(root, ".ctc/intelligence/vision/vision-1.json"))).toBe(true);
  });

  it("rejects path traversal and escapes in ids and paths", () => {
    const root = tempRoot();
    const store = new IntelligenceStore(root);
    expect(() => store.save("vision", "../escape", ProjectVisionSchema, vision())).toThrow(StorePathError);
    expect(() => resolveInside(root, "../outside.txt")).toThrow(StorePathError);
    expect(() => resolveInside(root, "/etc/passwd")).toThrow(StorePathError);
    expect(resolveInside(root, "src/app.ts")).toBe(path.join(path.resolve(root), "src/app.ts"));
  });

  it("refuses to persist plaintext credentials", () => {
    const root = tempRoot();
    const store = new IntelligenceStore(root);
    const withSecret = { ...vision(), rawIdea: "token sk-abcdefghijklmnopqrstuvwxyz012345" };
    expect(() => store.save("vision", "vision-1", ProjectVisionSchema, withSecret)).toThrow(SecretStorageError);
  });

  it("detects concurrent writes with expectedVersion", () => {
    const root = tempRoot();
    const store = new IntelligenceStore(root);
    store.save("vision", "vision-1", ProjectVisionSchema, vision());
    expect(() => store.save("vision", "vision-1", ProjectVisionSchema, vision(), { expectedVersion: 0 })).toThrow(
      ConcurrentWriteError,
    );
    expect(store.save("vision", "vision-1", ProjectVisionSchema, vision(), { expectedVersion: 1 }).version).toBe(2);
  });

  it("migrates a legacy record without a schemaVersion", () => {
    const now = new Date().toISOString();
    const migrated = migrateEnvelope({
      kind: "vision",
      id: "vision-legacy",
      data: { id: "vision-legacy", title: "Legacy", createdAt: now, updatedAt: now },
    });
    expect(migrated.schemaVersion).toBe(1);
    expect(migrated.id).toBe("vision-legacy");
  });
});

describe("flight plan compiler", () => {
  it("orders tasks, groups waves, and finds the critical path", () => {
    const compiled = compileFlightPlan({
      id: "plan-1",
      visionRef: "vision-1",
      blueprintRef: "blueprint-1",
      tasks: [
        task({ id: "a", estimate: 2 }),
        task({ id: "b", dependsOn: ["a"], estimate: 3 }),
        task({ id: "c", dependsOn: ["a"], estimate: 1 }),
      ],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.schedule.waves).toEqual([["a"], ["b", "c"]]);
    expect(compiled.schedule.criticalPath).toEqual(["a", "b"]);
    expect(compiled.schedule.totalEstimate).toBe(5);
    expect(schedule(compiled.plan.tasks).order).toEqual(["a", "b", "c"]);
  });

  it("rejects missing dependencies and cycles", () => {
    const missing = compileFlightPlan({
      id: "p",
      visionRef: "v",
      blueprintRef: "b",
      tasks: [task({ id: "a", dependsOn: ["ghost"] })],
    });
    expect(missing.ok).toBe(false);
    const cyclic = compileFlightPlan({
      id: "p",
      visionRef: "v",
      blueprintRef: "b",
      tasks: [task({ id: "a", dependsOn: ["b"] }), task({ id: "b", dependsOn: ["a"] })],
    });
    expect(cyclic.ok).toBe(false);
  });
});

describe("task state machine and verification", () => {
  it("enforces valid transitions and dependency order", () => {
    const base = plan();
    expect(transitionTask(base, "a", "ready").ok).toBe(false);
    const approved = grantApproval(base, "a");
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    const ready = transitionTask(approved.plan, "a", "ready");
    expect(ready.ok).toBe(true);
    if (!ready.ok) return;
    const executing = transitionTask(ready.plan, "a", "executing");
    expect(executing.ok).toBe(true);
    if (!executing.ok) return;
    const approveB = grantApproval(executing.plan, "b");
    if (!approveB.ok) throw new Error("approval b");
    const readyB = transitionTask(approveB.plan, "b", "ready");
    if (!readyB.ok) throw new Error("ready b");
    const blockedB = transitionTask(readyB.plan, "b", "executing");
    expect(blockedB.ok).toBe(false);
    if (!blockedB.ok) expect(blockedB.errors.join(" ")).toContain("blocked by");
  });

  it("never treats skipped evidence as a pass", () => {
    const base = plan();
    const skipped = evaluateCompletion(base, "a", [evidence(base, "a", "skipped")]);
    expect(skipped.complete).toBe(false);
    expect(skipped.blockers.join(" ")).toContain("skipped");
    const missing = evaluateCompletion(base, "a", []);
    expect(missing.complete).toBe(false);
    const passed = evaluateCompletion(base, "a", [evidence(base, "a", "passed")]);
    expect(passed.complete).toBe(true);
  });

  it("refuses completion without passing mandatory verification", () => {
    const base = plan();
    let current = grantApproval(base, "a");
    if (!current.ok) throw new Error("approval");
    current = transitionTask(current.plan, "a", "ready");
    if (!current.ok) throw new Error("ready");
    current = transitionTask(current.plan, "a", "executing");
    if (!current.ok) throw new Error("executing");
    current = transitionTask(current.plan, "a", "verifying");
    if (!current.ok) throw new Error("verifying");
    const failed = transitionTask(current.plan, "a", "completed", { evidence: [evidence(current.plan, "a", "failed")] });
    expect(failed.ok).toBe(false);
    const done = transitionTask(current.plan, "a", "completed", { evidence: [evidence(current.plan, "a", "passed")] });
    expect(done.ok).toBe(true);
    if (done.ok) expect(done.plan.tasks.find((item) => item.id === "a")?.completedAt).not.toBeNull();
  });

  it("blocks release when tasks are incomplete", () => {
    const base = plan();
    const readiness = evaluateReleaseReadiness(base, [], { id: "rel-1", version: "0.1.0" });
    expect(readiness.record.status).toBe("blocked");
    expect(readiness.blockers.length).toBeGreaterThan(0);
    expect(summarizeEvidence([evidence(base, "a", "passed")])).toMatchObject({ passed: 1, failed: 0 });
  });
});

describe("requirement change invalidation", () => {
  it("resets affected tasks, dependents, approvals, and evidence", () => {
    const base = plan();
    const granted = grantApproval(base, "a");
    if (!granted.ok) throw new Error("approval");
    const withEvidence: FlightPlanDocument = {
      ...granted.plan,
      tasks: granted.plan.tasks.map((item) => (item.id === "a" ? { ...item, status: "completed", evidenceRefs: ["ev-1"] } : item)),
    };
    const result = invalidateForRequirementChange(withEvidence, ["req-1"]);
    expect(result.affectedTaskIds).toEqual(["a", "b", "c"]);
    expect(result.invalidatedApprovals).toContain("a");
    expect(result.supersededEvidenceTaskIds).toContain("a");
    const reset = result.plan.tasks.find((item) => item.id === "a");
    expect(reset?.status).toBe("proposed");
    expect(reset?.approval).toBe("required");
    expect(reset?.evidenceRefs).toEqual([]);
    expect(result.plan.version).toBe(withEvidence.version + 1);
  });
});

describe("change contract enforcement", () => {
  it("allows an in-scope write on an approved contract", () => {
    const root = tempRoot();
    const decision = evaluateChange({ root, contract: contract(), relativePath: "src/app.ts", operation: "write" });
    expect(decision.allowed).toBe(true);
    expect(decision.violations).toEqual([]);
  });

  it("blocks protected, out-of-scope, traversal, expired, and unapproved changes", () => {
    const root = tempRoot();
    const cases = [
      evaluateChange({ root, contract: contract(), relativePath: ".env", operation: "write" }),
      evaluateChange({ root, contract: contract(), relativePath: "web/index.ts", operation: "write" }),
      evaluateChange({ root, contract: contract(), relativePath: "../escape.ts", operation: "write" }),
      evaluateChange({
        root,
        contract: contract({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
        relativePath: "src/app.ts",
        operation: "write",
      }),
      evaluateChange({ root, contract: contract({ approvalStatus: "pending" }), relativePath: "src/app.ts", operation: "write" }),
      evaluateChange({ root, contract: contract(), relativePath: "src/app.ts", operation: "delete" }),
    ];
    for (const decision of cases) expect(decision.allowed).toBe(false);
    expect(cases[0]?.violations.map((item) => item.code)).toContain("PROTECTED_PATH");
    expect(cases[1]?.violations.map((item) => item.code)).toContain("OUTSIDE_SCOPE");
    expect(cases[2]?.violations.map((item) => item.code)).toContain("PATH_ESCAPE");
    expect(cases[3]?.violations.map((item) => item.code)).toContain("CONTRACT_EXPIRED");
    expect(cases[4]?.violations.map((item) => item.code)).toContain("CONTRACT_NOT_APPROVED");
    expect(cases[5]?.violations.map((item) => item.code)).toContain("OPERATION_NOT_ALLOWED");
  });

  it("flags shell commands that may bypass the contract", () => {
    const indicators = shellWriteIndicators("rm -rf src && git reset --hard && npm install left-pad");
    expect(indicators).toEqual(expect.arrayContaining(["file removal", "git rewrite", "package install"]));
    expect(shellWriteIndicators("git status")).toEqual([]);
  });
});
