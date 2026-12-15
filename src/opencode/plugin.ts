import path from "node:path";

import { z } from "zod";

import {
  approveContract,
  compileProject,
  createContract,
  flightPlanReport,
  guardChange,
  intelligenceExport,
  loadFlightPlan,
  persistFlightPlan,
  projectMarkdown,
  recordEvidence,
  releaseReport,
  replanForRequirements,
  saveDocument,
  statusSummary,
  verifyDependencies,
} from "./handlers.js";
import { loadVision } from "../intelligence/pipeline.js";
import { recommendArchitecture } from "../intelligence/architecture.js";
import { analyzeRequirements, discoveryQuestions } from "../intelligence/discovery.js";
import { generateDesignSpec } from "../intelligence/design.js";
import { shellWriteIndicators } from "../intelligence/contract.js";
import { ChangeContractSchema, ProjectVisionSchema } from "../intelligence/schemas.js";
import { IntelligenceStore } from "../intelligence/store.js";

export interface VectorPluginInput {
  directory: string;
  worktree?: string;
  [key: string]: unknown;
}

export interface VectorPluginOptions {
  enforceShell?: boolean;
  requireContract?: boolean;
  registerCommands?: boolean;
}

interface ToolContext {
  directory?: string;
  worktree?: string;
  sessionID?: string;
  [key: string]: unknown;
}

interface ToolDefinition {
  description: string;
  args: z.ZodRawShape;
  execute(args: Record<string, unknown>, context: ToolContext): Promise<string>;
}

interface Hooks {
  config?(config: Record<string, unknown>): Promise<void>;
  tool?: Record<string, ToolDefinition>;
  "tool.execute.before"?(input: { tool: string; sessionID: string; callID: string }, output: { args: Record<string, unknown> }): Promise<void>;
  event?(input: { event: { type: string; properties?: Record<string, unknown> } }): Promise<void>;
}

const MUTATING_TOOLS = new Set(["edit", "write", "patch", "apply_patch", "multiedit", "create_file", "str_replace_editor"]);

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

function relativeTo(root: string, candidate: string): string {
  const normalized = normalizeSlashes(candidate);
  if (path.isAbsolute(candidate)) return normalizeSlashes(path.relative(root, candidate));
  return normalized.replace(/^\.\//, "");
}

function resolveRoot(fallback: VectorPluginInput, context?: ToolContext): string {
  return context?.worktree ?? context?.directory ?? fallback.worktree ?? fallback.directory;
}

function candidatePath(args: Record<string, unknown>): string | null {
  for (const key of ["filePath", "file_path", "path", "file", "filename"]) {
    const value = args[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

function buildCommands(): Record<string, { description: string; template: string }> {
  const command = (description: string, template: string) => ({ description, template });
  return {
    "vector-init": command(
      "Start a Vector CTC project intelligence session.",
      "Call vector_status. If no flight plan exists, ask only the necessary discovery questions, then call vector_project (action=compile) with the structured vision. Do not write source files until an approved change contract exists.",
    ),
    "vector-vision": command(
      "Capture or revise the Project Vision.",
      "Call vector_status, then ask only the necessary discovery questions. Call vector_architect with the structured vision to surface contradictions and omissions, then call vector_project (action=compile) to persist and compile. Distinguish confirmed, assumed, recommended, unresolved, and optional requirements.",
    ),
    "vector-architect": command(
      "Produce architecture recommendations and ADRs.",
      "Call vector_architect (persist=true) to recommend technologies, evidence, alternatives, and tradeoffs. Mark every unverified fact as unverified; never invent versions or prices.",
    ),
    "vector-stack": command(
      "Inspect or update the technology stack.",
      "Call vector_status and vector_flightplan. Summarize the selected stack and surface verified vs unverified selections.",
    ),
    "vector-design": command(
      "Produce design tokens and wireframes.",
      "Call vector_project (action=compile) to generate the design spec with tokens, states, and accessibility requirements, or refine it with vector_document (kind=design). Bind approved design nodes to implementation tasks.",
    ),
    "vector-market": command(
      "Produce commercial, SEO, and launch intelligence.",
      "Call vector_project (action=compile) to generate the market plan and task drafts. Translate approved commercial requirements into engineering tasks, then update the plan with vector_flightplan. Do not spend money or publish externally without explicit authorization.",
    ),
    "vector-blueprint": command(
      "Inspect the project blueprint.",
      "Call vector_project (action=report) for a human-readable blueprint, or vector_status for counts. Summarize nodes, status, dependencies, and unresolved decisions.",
    ),
    "vector-flightplan": command(
      "Compile or inspect the executable FlightPlan.",
      "Call vector_flightplan. Report the dependency waves, critical path, eligible tasks, blocked tasks, and per-task completion blockers.",
    ),
    "vector-execute": command(
      "Begin controlled implementation of the next eligible task.",
      "Call vector_flightplan. Select one eligible task, create a change contract with vector_contract (action=create), have the developer approve it, then implement only within the contract scope.",
    ),
    "vector-guard": command(
      "Check whether a mutation is authorized.",
      "Call vector_guard with the intended path and operation. A denied decision means the bytes are not authorized; do not bypass it with another tool.",
    ),
    "vector-verify": command(
      "Record verification evidence and check task completion.",
      "Run the task's mandatory verification commands. Record each result with vector_evidence. Never record skipped or unavailable checks as passed.",
    ),
    "vector-replan": command(
      "Revise the plan after a requirement change.",
      "Call vector_replan with the changed requirement ids. Report affected tasks, invalidated approvals, and superseded evidence before re-approving work.",
    ),
    "vector-audit": command(
      "Inspect the enforcement and decision audit trail.",
      "Call vector_status and summarize the recorded audit events, contract decisions, and verification history.",
    ),
    "vector-status": command(
      "Show Vector CTC status inside OpenCode.",
      "Call vector_status and report the active vision, blueprint, flight plan, contract, evidence counts, and blockers.",
    ),
    "vector-export": command(
      "Export the portable Vector CTC intelligence bundle.",
      "Call vector_project (action=export) for the JSON bundle and markdown, or vector_project (action=report) for a human-readable plan. Never export secrets or unverified claims as facts.",
    ),
    "vector-launch": command(
      "Assess release readiness.",
      "Call vector_release. Report blockers and confirm mandatory verification passed. Require explicit authorization before any production deployment or irreversible infrastructure change.",
    ),
  };
}

function buildTools(fallback: VectorPluginInput, options: VectorPluginOptions): Record<string, ToolDefinition> {
  return {
    vector_status: {
      description: "Report the active Vector CTC vision, blueprint, flight plan, contract, verification evidence, and audit counts.",
      args: {},
      async execute(_args, context) {
        return json(statusSummary(resolveRoot(fallback, context)));
      },
    },
    vector_flightplan: {
      description: "Inspect the active FlightPlan schedule, or compile and persist a new one when tasks are supplied.",
      args: {
        id: z.string().optional().describe("Plan id when compiling a new plan."),
        visionRef: z.string().optional(),
        blueprintRef: z.string().optional(),
        status: z.enum(["draft", "approved", "active", "superseded"]).optional(),
        tasks: z.array(z.unknown()).optional().describe("Execution tasks to compile and persist."),
      },
      async execute(args, context) {
        const root = resolveRoot(fallback, context);
        if (Array.isArray(args.tasks)) {
          const compiled = persistFlightPlan(root, {
            id: String(args.id ?? `plan-${Date.now()}`),
            visionRef: String(args.visionRef ?? "vision"),
            blueprintRef: String(args.blueprintRef ?? "blueprint"),
            status: (args.status as "draft" | "approved" | "active" | "superseded" | undefined) ?? "draft",
            tasks: args.tasks as never,
          });
          return json(compiled);
        }
        return json(flightPlanReport(root));
      },
    },
    vector_contract: {
      description: "Create, approve, or list change contracts that authorize mutations within a task scope.",
      args: {
        action: z.enum(["create", "approve", "list"]).describe("Contract operation."),
        contractId: z.string().optional(),
        planId: z.string().optional(),
        taskId: z.string().optional(),
        allowedGlobs: z.array(z.string()).optional(),
        protectedGlobs: z.array(z.string()).optional(),
        allowedOperations: z.array(z.enum(["write", "patch", "delete"])).optional(),
        approvedBy: z.string().optional(),
        note: z.string().optional(),
      },
      async execute(args, context) {
        const root = resolveRoot(fallback, context);
        if (args.action === "list") {
          return json(new IntelligenceStore(root).list("contract", ChangeContractSchema));
        }
        if (args.action === "approve") {
          if (typeof args.contractId !== "string") return json({ ok: false, error: "contractId is required." });
          return json(approveContract(root, { contractId: args.contractId, approvedBy: String(args.approvedBy ?? "developer"), note: String(args.note ?? "") }));
        }
        return json(
          createContract(root, {
            contractId: String(args.contractId ?? `contract-${Date.now()}`),
            planId: String(args.planId ?? "active"),
            taskId: String(args.taskId ?? "task"),
            allowedGlobs: (args.allowedGlobs as string[] | undefined) ?? ["src/**"],
            protectedGlobs: (args.protectedGlobs as string[] | undefined) ?? [],
            allowedOperations: (args.allowedOperations as Array<"write" | "patch" | "delete"> | undefined) ?? ["write", "patch"],
          }),
        );
      },
    },
    vector_guard: {
      description: "Evaluate a proposed mutation against the active approved change contract. Denied means the bytes are unauthorized.",
      args: {
        path: z.string().describe("Repo-relative or absolute target path."),
        operation: z.enum(["write", "patch", "delete"]).default("write"),
        contractId: z.string().optional(),
      },
      async execute(args, context) {
        const root = resolveRoot(fallback, context);
        const relativePath = relativeTo(root, String(args.path));
        return json(guardChange(root, { relativePath, operation: args.operation as "write" | "patch" | "delete", contractId: args.contractId as string | undefined, requireContract: options.requireContract ?? true }));
      },
    },
    vector_evidence: {
      description: "Record a verification result. Skipped or unavailable results never count as passing.",
      args: {
        planId: z.string(),
        taskId: z.string(),
        checkId: z.string(),
        kind: z.enum(["build", "typecheck", "lint", "unit", "integration", "e2e", "security", "dependency", "accessibility", "visual", "deployment"]),
        status: z.enum(["passed", "failed", "skipped", "unavailable", "inconclusive"]),
        command: z.string().optional(),
        exitCode: z.number().int().nullable().optional(),
        outputSummary: z.string().optional(),
        references: z.array(z.string()).optional(),
      },
      async execute(args, context) {
        const root = resolveRoot(fallback, context);
        return json(
          recordEvidence(root, {
            planId: String(args.planId),
            taskId: String(args.taskId),
            checkId: String(args.checkId),
            kind: args.kind as never,
            status: args.status as never,
            command: args.command as string | undefined,
            exitCode: args.exitCode as number | null | undefined,
            outputSummary: args.outputSummary as string | undefined,
            references: args.references as string[] | undefined,
          }),
        );
      },
    },
    vector_replan: {
      description: "Revise the FlightPlan after requirements change, invalidating affected approvals and evidence.",
      args: {
        requirementIds: z.array(z.string()).min(1),
      },
      async execute(args, context) {
        return json(replanForRequirements(resolveRoot(fallback, context), args.requirementIds as string[]));
      },
    },
    vector_document: {
      description: "Validate and persist a vision, blueprint, design, architecture decision, or risk document.",
      args: {
        kind: z.enum(["vision", "blueprint", "design", "architecture", "risk"]),
        data: z.record(z.string(), z.unknown()),
      },
      async execute(args, context) {
        return json(saveDocument(resolveRoot(fallback, context), args.kind as never, args.data));
      },
    },
    vector_project: {
      description: "Compile a Project Vision into architecture decisions, a Blueprint, design spec, market plan, and executable FlightPlan; or export/report the stored intelligence bundle.",
      args: {
        action: z.enum(["compile", "report", "export"]).default("compile"),
        vision: z.record(z.string(), z.unknown()).optional().describe("Structured Project Vision. Falls back to the stored vision."),
        persist: z.boolean().optional().describe("Persist generated documents. Defaults to true."),
        blueprintId: z.string().optional(),
        planId: z.string().optional(),
        allowedGlobs: z.array(z.string()).optional(),
        buildCommand: z.string().optional(),
        typecheckCommand: z.string().optional(),
        testCommand: z.string().optional(),
      },
      async execute(args, context) {
        const root = resolveRoot(fallback, context);
        if (args.action === "report") return projectMarkdown(root);
        if (args.action === "export") return json(intelligenceExport(root));
        const vision = (args.vision as Record<string, unknown> | undefined) ?? loadVision(root);
        if (!vision) return json({ ok: false, errors: ["No vision supplied and none is stored."] });
        return json(
          compileProject(root, vision, {
            persist: args.persist as boolean | undefined,
            blueprintId: args.blueprintId as string | undefined,
            planId: args.planId as string | undefined,
            allowedGlobs: args.allowedGlobs as string[] | undefined,
            buildCommand: args.buildCommand as string | undefined,
            typecheckCommand: args.typecheckCommand as string | undefined,
            testCommand: args.testCommand as string | undefined,
          }),
        );
      },
    },
    vector_architect: {
      description: "Analyze a vision and recommend architecture decisions without inventing verified facts. Optionally persist decisions and a design spec.",
      args: {
        vision: z.record(z.string(), z.unknown()).optional().describe("Structured Project Vision. Falls back to the stored vision."),
        persist: z.boolean().optional(),
        design: z.boolean().optional().describe("Also generate and persist a design spec."),
      },
      async execute(args, context) {
        const root = resolveRoot(fallback, context);
        const visionInput = (args.vision as Record<string, unknown> | undefined) ?? loadVision(root);
        if (!visionInput) return json({ ok: false, errors: ["No vision supplied and none is stored."] });
        const parsed = ProjectVisionSchema.safeParse(visionInput);
        if (!parsed.success) return json({ ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "vision"}: ${issue.message}`) });
        const recommendation = recommendArchitecture(parsed.data);
        const analysis = analyzeRequirements(parsed.data);
        const questions = discoveryQuestions(parsed.data);
        if (args.persist) {
          for (const decision of recommendation.decisions) saveDocument(root, "architecture", decision);
          if (args.design) saveDocument(root, "design", generateDesignSpec(parsed.data, recommendation));
        }
        return json({ recommendation, analysis, questions });
      },
    },
    vector_release: {
      description: "Assess release readiness from the FlightPlan and verification evidence.",
      args: {
        version: z.string().min(1),
      },
      async execute(args, context) {
        return json(releaseReport(resolveRoot(fallback, context), String(args.version)));
      },
    },
    vector_verify_deps: {
      description: "Verify registry technologies against the npm registry and OSV for licenses, resolved versions, and advisories. Fails closed and supports offline cache reads.",
      args: {
        ids: z.array(z.string()).optional().describe("Registry technology ids to verify. Defaults to the full registry."),
        offline: z.boolean().optional().describe("Read cached results only; never call the network."),
      },
      async execute(args, context) {
        return json(
          await verifyDependencies(resolveRoot(fallback, context), {
            ids: args.ids as string[] | undefined,
            offline: args.offline === true,
          }),
        );
      },
    },
  };
}

export function createVectorCtcPlugin(pluginOptions: VectorPluginOptions = {}) {
  return async (input: VectorPluginInput): Promise<Hooks> => {
    const options: VectorPluginOptions = { requireContract: true, registerCommands: true, ...pluginOptions };
    const hooks: Hooks = {
      tool: buildTools(input, options),
      async "tool.execute.before"(toolInput, output) {
        const root = resolveRoot(input);
        if (!loadFlightPlan(root)) return;
        if (MUTATING_TOOLS.has(toolInput.tool)) {
          const candidate = candidatePath(output.args);
          if (!candidate) return;
          const relativePath = relativeTo(root, candidate);
          const result = guardChange(root, { relativePath, operation: "write", requireContract: options.requireContract ?? true });
          if (!result.decision.allowed) {
            const detail = result.decision.violations.map((item) => `${item.code}: ${item.message}`).join("; ");
            throw new Error(`[CTC GUARD] Blocked ${toolInput.tool} on ${relativePath}. ${detail}`);
          }
          return;
        }
        if (toolInput.tool === "bash") {
          const command = String(output.args.command ?? "");
          const indicators = shellWriteIndicators(command);
          if (indicators.length === 0) return;
          new IntelligenceStore(root).recordAudit({
            actor: "vectorctc",
            action: "shell.write_indicator",
            subject: toolInput.callID,
            outcome: options.enforceShell ? "denied" : "recorded",
            detail: indicators.join(","),
          });
          if (options.enforceShell) {
            throw new Error(`[CTC GUARD] Shell command may bypass the change contract: ${indicators.join(", ")}. Use an authorized edit tool or ask the developer to approve this command.`);
          }
        }
      },
      async event(eventInput) {
        if (eventInput.event.type !== "file.edited") return;
        const file = eventInput.event.properties?.file;
        if (typeof file !== "string") return;
        const root = resolveRoot(input);
        if (!loadFlightPlan(root)) return;
        new IntelligenceStore(root).recordAudit({
          actor: "vectorctc",
          action: "file.edited",
          subject: relativeTo(root, file),
          outcome: "recorded",
          detail: "observed outside contract check",
        });
      },
    };
    if (options.registerCommands ?? true) {
      hooks.config = async (config) => {
        const existing = (config.command as Record<string, unknown> | undefined) ?? {};
        config.command = { ...buildCommands(), ...existing };
      };
    }
    return hooks;
  };
}

export default createVectorCtcPlugin;
