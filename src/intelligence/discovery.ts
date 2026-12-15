import type { ProjectVision, Requirement } from "./schemas.js";

export interface DiscoveryQuestion {
  id: string;
  question: string;
  why: string;
}

const SIGNALS = {
  auth: /\b(auth|login|sign[- ]?in|account|user|sso|oauth|session)\b/i,
  payments: /\b(payment|billing|subscription|monetiz|stripe|checkout|invoice)\b/i,
  personalData: /\b(user data|profile|email address|personal|pii|gdpr|privacy)\b/i,
  ui: /\b(ui|dashboard|interface|screen|page|frontend|website|web app|design)\b/i,
  api: /\b(api|endpoint|service|backend|server|integration)\b/i,
  realtime: /\b(realtime|real[- ]time|live|websocket|collaborat)\b/i,
  mobile: /\b(mobile|ios|android|phone|app store)\b/i,
  accessibility: /\b(accessib|a11y|screen reader|keyboard|wcag)\b/i,
  data: /\b(database|storage|persist|records?|history|search)\b/i,
  ai: /\b(ai|llm|model|embedding|vector|agent|memory)\b/i,
};

export function visionSignals(vision: ProjectVision): Record<keyof typeof SIGNALS, boolean> {
  const text = [
    vision.title,
    vision.rawIdea,
    vision.preferredImplementation,
    ...vision.outcomes,
    ...vision.requirements.map((requirement) => requirement.text),
  ].join(" ");
  return Object.fromEntries(
    Object.entries(SIGNALS).map(([key, pattern]) => [key, pattern.test(text)]),
  ) as Record<keyof typeof SIGNALS, boolean>;
}

export function analyzeRequirements(vision: ProjectVision): {
  counts: Record<Requirement["kind"], number>;
  contradictions: string[];
  omissions: string[];
  musts: Requirement[];
  unresolved: string[];
  duplicateIds: string[];
} {
  const counts: Record<Requirement["kind"], number> = {
    confirmed: 0,
    assumption: 0,
    recommended: 0,
    unresolved: 0,
    optional: 0,
  };
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  for (const requirement of vision.requirements) {
    counts[requirement.kind] = (counts[requirement.kind] ?? 0) + 1;
    if (seen.has(requirement.id)) duplicateIds.push(requirement.id);
    seen.add(requirement.id);
  }
  const signals = visionSignals(vision);
  const omissions: string[] = [];
  if ((signals.auth || signals.personalData) && !vision.requirements.some((item) => /security|privacy|encrypt|auth/i.test(item.text))) {
    omissions.push("Security and privacy requirements are implied but not stated.");
  }
  if (signals.payments && !vision.requirements.some((item) => /payment|billing|refund|tax|invoice/i.test(item.text))) {
    omissions.push("Payment lifecycle requirements (refunds, tax, failures, webhooks) are not stated.");
  }
  if (signals.ui && !vision.requirements.some((item) => /accessib|a11y|keyboard|screen reader/i.test(item.text))) {
    omissions.push("Accessibility requirements are not stated for a user-facing interface.");
  }
  if (signals.realtime && !vision.requirements.some((item) => /conflict|offline|latency|sync/i.test(item.text))) {
    omissions.push("Realtime behavior lacks conflict, offline, and latency expectations.");
  }
  if (signals.mobile && !vision.requirements.some((item) => /mobile|ios|android|offline/i.test(item.text))) {
    omissions.push("Mobile platform requirements are implied but not stated.");
  }
  if (vision.requirements.length > 0 && !vision.requirements.some((item) => item.priority === "must")) {
    omissions.push("No requirement is marked 'must'. Prioritization is unresolved.");
  }

  const contradictions = detectContradictions(vision.requirements);
  return {
    counts,
    contradictions,
    omissions,
    musts: vision.requirements.filter((requirement) => requirement.priority === "must"),
    unresolved: vision.requirements.filter((requirement) => requirement.kind === "unresolved").map((requirement) => requirement.id),
    duplicateIds,
  };
}

const OPPOSITES: Array<{ a: RegExp; b: RegExp; label: string }> = [
  { a: /read[- ]only/i, b: /\b(write|edit|create|update|delete)\b/i, label: "read-only vs write access" },
  { a: /\boffline\b/i, b: /real[- ]?time (sync|collaboration)/i, label: "offline vs realtime sync" },
  { a: /\bno (auth|login|accounts?)\b/i, b: /\b(multi[- ]?user|accounts?|login|sso)\b/i, label: "no authentication vs user accounts" },
  { a: /\bno external (api|service|integration)/i, b: /\b(third[- ]party|external api|integration)\b/i, label: "no external services vs required integration" },
];

function detectContradictions(requirements: readonly Requirement[]): string[] {
  const found: string[] = [];
  for (let i = 0; i < requirements.length; i += 1) {
    for (let j = i + 1; j < requirements.length; j += 1) {
      const left = requirements[i];
      const right = requirements[j];
      if (!left || !right) continue;
      for (const rule of OPPOSITES) {
        if ((rule.a.test(left.text) && rule.b.test(right.text)) || (rule.b.test(left.text) && rule.a.test(right.text))) {
          found.push(`${rule.label}: '${left.id}' and '${right.id}'.`);
        }
      }
    }
  }
  return found;
}

export function discoveryQuestions(vision: ProjectVision): DiscoveryQuestion[] {
  const questions: DiscoveryQuestion[] = [];
  const signals = visionSignals(vision);
  if (vision.audience.length === 0) {
    questions.push({ id: "audience", question: "Who is the intended audience, and what are their primary personas?", why: "Scope and permissions depend on the audience." });
  }
  if (vision.outcomes.length === 0) {
    questions.push({ id: "outcomes", question: "What outcomes must the product achieve for it to be successful?", why: "Acceptance and verification derive from outcomes." });
  }
  if (vision.requirements.length === 0) {
    questions.push({ id: "requirements", question: "List the required features and the optional features separately.", why: "The FlightPlan needs concrete requirements." });
  }
  if (vision.preferredImplementation.trim().length === 0) {
    questions.push({ id: "stack", question: "Is there a preferred language, framework, or platform, or should we recommend one?", why: "Architecture recommendations should respect existing constraints." });
  }
  if (vision.requirements.length > 0 && !vision.requirements.some((item) => item.kind === "confirmed")) {
    questions.push({ id: "confirmation", question: "Which of these requirements are confirmed versus assumptions?", why: "Only confirmed requirements may authorize implementation." });
  }
  if (signals.auth || signals.personalData) {
    questions.push({ id: "security", question: "What authentication, authorization, data retention, and privacy obligations apply?", why: "Security boundaries must be explicit." });
  }
  if (signals.payments) {
    questions.push({ id: "billing", question: "What payment model, tax handling, refund policy, and failure recovery are required?", why: "Billing has irreversible and regulatory consequences." });
  }
  if (signals.realtime) {
    questions.push({ id: "consistency", question: "How should conflicts, offline edits, and latency be handled?", why: "Realtime behavior is not free." });
  }
  if (signals.ui) {
    questions.push({ id: "a11y", question: "Which devices, browsers, and accessibility standard must be supported?", why: "Interface verification and design tokens depend on it." });
  }
  return questions;
}

export function isEmptyVision(vision: ProjectVision): boolean {
  return (
    vision.requirements.length === 0 &&
    vision.outcomes.length === 0 &&
    vision.audience.length === 0 &&
    vision.rawIdea.trim().length === 0
  );
}
