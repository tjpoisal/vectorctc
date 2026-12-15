import { IntelligenceStore } from "./store.js";
import { analyzeRequirements, discoveryQuestions, type DiscoveryQuestion } from "./discovery.js";
import { recommendArchitecture, type ArchitectureRecommendation } from "./architecture.js";
import { buildBlueprint, tasksFromBlueprint, validateBlueprint, type TaskDraftOptions } from "./blueprint.js";
import { compileFlightPlan, type FlightPlanSchedule } from "./flightplan.js";
import { generateDesignSpec } from "./design.js";
import { generateMarketPlan, type MarketPlan } from "./market.js";
import {
  ArchitectureDecisionSchema,
  BlueprintDocumentSchema,
  DesignSpecSchema,
  FlightPlanDocumentSchema,
  ProjectVisionSchema,
  type ArchitectureDecision,
  type BlueprintDocument,
  type DesignSpec,
  type FlightPlanDocument,
  type ProjectVision,
} from "./schemas.js";

export interface PipelineOptions extends TaskDraftOptions {
  blueprintId?: string;
  planId?: string;
  persist?: boolean;
  now?: string;
}

export interface PipelineResult {
  vision: ProjectVision;
  analysis: ReturnType<typeof analyzeRequirements>;
  questions: DiscoveryQuestion[];
  recommendation: ArchitectureRecommendation;
  blueprint: BlueprintDocument;
  blueprintErrors: string[];
  design: DesignSpec;
  market: MarketPlan;
  plan: FlightPlanDocument;
  schedule: FlightPlanSchedule;
}

export type PipelineFailure = { ok: false; errors: string[] };
export type PipelineSuccess = { ok: true; result: PipelineResult };

export function runPipeline(
  root: string,
  visionInput: ProjectVision,
  options: PipelineOptions = {},
): PipelineSuccess | PipelineFailure {
  const now = options.now ?? new Date().toISOString();
  const parsedVision = ProjectVisionSchema.safeParse({ ...visionInput, updatedAt: now });
  if (!parsedVision.success) {
    return { ok: false, errors: parsedVision.error.issues.map((issue) => `${issue.path.join(".") || "vision"}: ${issue.message}`) };
  }
  const vision = parsedVision.data;
  const analysis = analyzeRequirements(vision);
  const recommendation = recommendArchitecture(vision);
  if (recommendation.needsDiscovery) {
    return {
      ok: false,
      errors: [
        "The vision is empty. Answer discovery questions before generating architecture.",
        ...recommendation.questions.map((question) => `${question.id}: ${question.question}`),
      ],
    };
  }

  const blueprint = buildBlueprint({
    id: options.blueprintId ?? `blueprint-${vision.id}`,
    vision,
    recommendation,
    now,
  });
  const blueprintErrors = validateBlueprint(blueprint);
  if (blueprintErrors.length > 0) return { ok: false, errors: blueprintErrors };

  const design = generateDesignSpec(vision, recommendation, now);
  const market = generateMarketPlan(vision, options);
  const tasks = tasksFromBlueprint(blueprint, vision, options);
  if (tasks.length === 0) {
    return { ok: false, errors: ["The blueprint produced no implementation tasks. Add requirements or milestone nodes."] };
  }
  const planId = options.planId ?? `plan-${vision.id}`;
  const compiled = compileFlightPlan(
    { id: planId, visionRef: vision.id, blueprintRef: blueprint.id, tasks, status: "draft" },
    now,
  );
  if (!compiled.ok) return { ok: false, errors: compiled.errors };

  if (options.persist ?? true) {
    const store = new IntelligenceStore(root);
    store.save("vision", vision.id, ProjectVisionSchema, vision);
    for (const decision of recommendation.decisions) {
      store.save("architecture", decision.id, ArchitectureDecisionSchema, decision);
    }
    store.save("blueprint", blueprint.id, BlueprintDocumentSchema, blueprint);
    store.save("design", design.id, DesignSpecSchema, design);
    store.save("flightplan", "active", FlightPlanDocumentSchema, compiled.plan);
    store.recordAudit({
      actor: "vectorctc",
      action: "pipeline.compile",
      subject: vision.id,
      outcome: "allowed",
      detail: `blueprint=${blueprint.id} tasks=${compiled.plan.tasks.length} decisions=${recommendation.decisions.length}`,
    });
  }

  return {
    ok: true,
    result: {
      vision,
      analysis,
      questions: discoveryQuestions(vision),
      recommendation,
      blueprint,
      blueprintErrors,
      design,
      market,
      plan: compiled.plan,
      schedule: compiled.schedule,
    },
  };
}

export function loadVision(root: string, id?: string): ProjectVision | null {
  const store = new IntelligenceStore(root);
  if (id) return store.load("vision", id, ProjectVisionSchema);
  return store.load("vision", "vision", ProjectVisionSchema) ?? store.list("vision", ProjectVisionSchema)[0] ?? null;
}

export function loadDecision(root: string, id: string): ArchitectureDecision | null {
  return new IntelligenceStore(root).load("architecture", id, ArchitectureDecisionSchema);
}
