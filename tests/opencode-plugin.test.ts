import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createVectorCtcPlugin } from "../src/opencode/plugin.js";
import { approveContract, createContract, persistFlightPlan } from "../src/opencode/handlers.js";
import type { ExecutionTask } from "../src/intelligence/schemas.js";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ctc-plugin-"));
}

function task(): ExecutionTask {
  return {
    id: "task-a",
    objective: "Build the settlements view",
    requirementRefs: ["req-1"],
    dependsOn: [],
    scope: { allowedGlobs: ["src/**"], protectedGlobs: [] },
    integrations: [],
    deliverables: ["src/settlements.ts"],
    acceptanceCriteria: ["renders"],
    verification: [{ id: "unit", kind: "unit", command: "npm test", mandatory: true }],
    risk: "medium",
    approval: "required",
    rollback: "",
    status: "proposed",
    estimate: 1,
    evidenceRefs: [],
    completedAt: null,
  };
}

async function readyPlugin(root: string, options = {}) {
  persistFlightPlan(root, { id: "plan-1", visionRef: "vision", blueprintRef: "blueprint", tasks: [task()] });
  createContract(root, { contractId: "contract-1", planId: "plan-1", taskId: "task-a", allowedGlobs: ["src/**"] });
  approveContract(root, { contractId: "contract-1", approvedBy: "tim" });
  return createVectorCtcPlugin(options)({ directory: root, worktree: root });
}

describe("vectorctc opencode plugin", () => {
  it("registers slash commands and tools", async () => {
    const root = tempRoot();
    const hooks = await readyPlugin(root);
    const config: Record<string, unknown> = {};
    await hooks.config?.(config);
    const commands = config.command as Record<string, unknown>;
    expect(Object.keys(commands)).toEqual(expect.arrayContaining(["vector-status", "vector-guard", "vector-verify", "vector-launch"]));
    expect(Object.keys(hooks.tool ?? {})).toEqual(
      expect.arrayContaining(["vector_status", "vector_flightplan", "vector_guard", "vector_evidence", "vector_release"]),
    );
  });

  it("reports status and enforces the active contract on mutating tools", async () => {
    const root = tempRoot();
    const hooks = await readyPlugin(root);
    const status = await hooks.tool?.vector_status.execute({}, { directory: root });
    expect(status).toContain("task-a");

    const allowed = await hooks.tool?.vector_guard?.execute({ path: "src/settlements.ts", operation: "write" }, { directory: root });
    expect(allowed).toContain('"allowed": true');

    await expect(
      hooks["tool.execute.before"]?.({ tool: "edit", sessionID: "s", callID: "c1" }, { args: { filePath: ".env" } }),
    ).rejects.toThrow(/CTC GUARD/);
    await expect(
      hooks["tool.execute.before"]?.({ tool: "write", sessionID: "s", callID: "c2" }, { args: { filePath: "web/page.tsx" } }),
    ).rejects.toThrow(/OUTSIDE_SCOPE/);
    await expect(
      hooks["tool.execute.before"]?.({ tool: "edit", sessionID: "s", callID: "c3" }, { args: { filePath: "src/settlements.ts" } }),
    ).resolves.toBeUndefined();
  });

  it("compiles a vision and exports the bundle through plugin tools", async () => {
    const root = tempRoot();
    const hooks = await createVectorCtcPlugin({ registerCommands: false })({ directory: root, worktree: root });
    const vision = {
      id: "vision-plugin",
      version: 1,
      title: "Expense approvals",
      rawIdea: "A web dashboard where staff sign in, submit expenses, and finance approves them.",
      audience: ["staff", "finance"],
      outcomes: ["Approvals happen without email threads"],
      requirements: [
        { id: "req-1", text: "Staff authenticate with SSO.", kind: "confirmed", priority: "must", source: "interview" },
        { id: "req-2", text: "Finance users can approve or reject records.", kind: "confirmed", priority: "must", source: "interview" },
      ],
      preferredImplementation: "TypeScript",
      contradictions: [],
      omissions: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const architect = await hooks.tool?.vector_architect?.execute({ vision }, { directory: root });
    expect(architect).toContain('"verifiedCount": 0');
    const compiled = await hooks.tool?.vector_project?.execute({ vision, allowedGlobs: ["src/**"] }, { directory: root });
    expect(compiled).toContain('"ok": true');
    const status = await hooks.tool?.vector_status?.execute({}, { directory: root });
    expect(status).toContain("plan-vision-plugin");
    const exported = await hooks.tool?.vector_project?.execute({ action: "export" }, { directory: root });
    expect(exported).toContain('"vision-plugin"');
  });

  it("records shell write indicators and blocks them only in strict mode", async () => {
    const root = tempRoot();
    const hooks = await readyPlugin(root);
    await expect(
      hooks["tool.execute.before"]?.({ tool: "bash", sessionID: "s", callID: "b1" }, { args: { command: "npm install left-pad" } }),
    ).resolves.toBeUndefined();

    const strictRoot = tempRoot();
    const strict = await readyPlugin(strictRoot, { enforceShell: true });
    await expect(
      strict["tool.execute.before"]?.({ tool: "bash", sessionID: "s", callID: "b2" }, { args: { command: "rm -rf src" } }),
    ).rejects.toThrow(/may bypass the change contract/);
  });
});
