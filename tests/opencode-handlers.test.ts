import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  approveContract,
  createContract,
  flightPlanReport,
  guardChange,
  persistFlightPlan,
  recordEvidence,
  releaseReport,
  statusSummary,
} from "../src/opencode/handlers.js";
import type { ExecutionTask } from "../src/intelligence/schemas.js";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ctc-oc-"));
}

function task(): ExecutionTask {
  return {
    id: "task-a",
    objective: "Implement the settlements view",
    requirementRefs: ["req-1"],
    dependsOn: [],
    scope: { allowedGlobs: ["src/**"], protectedGlobs: [] },
    integrations: [],
    deliverables: ["src/settlements.ts"],
    acceptanceCriteria: ["renders"],
    verification: [{ id: "unit", kind: "unit", command: "npm test", mandatory: true }],
    risk: "medium",
    approval: "required",
    rollback: "revert commit",
    status: "proposed",
    estimate: 1,
    evidenceRefs: [],
    completedAt: null,
  };
}

describe("opencode integration handlers", () => {
  it("persists a flight plan and reports scheduling state", () => {
    const root = tempRoot();
    const compiled = persistFlightPlan(root, {
      id: "plan-1",
      visionRef: "vision-1",
      blueprintRef: "blueprint-1",
      tasks: [task()],
    });
    expect(compiled.ok).toBe(true);
    const report = flightPlanReport(root);
    expect(report.plan?.id).toBe("plan-1");
    expect(report.completion[0]?.complete).toBe(false);
    expect(statusSummary(root).flightPlan?.tasks).toBe(1);
  });

  it("requires an approved contract before allowing a write", () => {
    const root = tempRoot();
    createContract(root, {
      contractId: "contract-1",
      planId: "plan-1",
      taskId: "task-a",
      allowedGlobs: ["src/**"],
    });
    const pending = guardChange(root, { relativePath: "src/app.ts", operation: "write" });
    expect(pending.decision.allowed).toBe(false);
    expect(pending.decision.violations.map((item) => item.code)).toContain("NO_ACTIVE_CONTRACT");

    const approved = approveContract(root, { contractId: "contract-1", approvedBy: "tim" });
    expect(approved.ok).toBe(true);
    const allowed = guardChange(root, { relativePath: "src/app.ts", operation: "write" });
    expect(allowed.decision.allowed).toBe(true);
    const protectedPath = guardChange(root, { relativePath: ".env", operation: "write" });
    expect(protectedPath.decision.allowed).toBe(false);
    expect(protectedPath.decision.violations.map((item) => item.code)).toContain("PROTECTED_PATH");
  });

  it("only completes a task with passing mandatory evidence", () => {
    const root = tempRoot();
    persistFlightPlan(root, { id: "plan-1", visionRef: "vision-1", blueprintRef: "blueprint-1", tasks: [task()] });
    const skipped = recordEvidence(root, {
      planId: "plan-1",
      taskId: "task-a",
      checkId: "unit",
      kind: "unit",
      status: "skipped",
    });
    expect(skipped.complete).toBe(false);
    const passed = recordEvidence(root, {
      planId: "plan-1",
      taskId: "task-a",
      checkId: "unit",
      kind: "unit",
      command: "npm test",
      status: "passed",
      exitCode: 0,
    });
    expect(passed.complete).toBe(true);
    const release = releaseReport(root, "0.1.0");
    expect(release.readiness?.record.status).toBe("blocked");
  });
});
