import type { DesignSpec, DesignToken, ProjectVision } from "./schemas.js";
import type { ArchitectureRecommendation } from "./architecture.js";
import { visionSignals } from "./discovery.js";

function token(name: string, category: DesignToken["category"], value: string, notes = ""): DesignToken {
  return { name, category, value, notes };
}

export function generateDesignSpec(
  vision: ProjectVision,
  recommendation: ArchitectureRecommendation,
  now = new Date().toISOString(),
): DesignSpec {
  const signals = visionSignals(vision);
  const tokens: DesignToken[] = [
    token("font.family.sans", "typography", "ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif", "Verify availability per platform."),
    token("font.family.mono", "typography", "ui-monospace, SFMono-Regular, Menlo, monospace"),
    token("font.scale", "typography", "1.125", "Modular scale; verify reading size at 200% zoom."),
    token("space.unit", "spacing", "4px"),
    token("space.scale", "spacing", "0, 4, 8, 12, 16, 24, 32, 48, 64"),
    token("radius.sm", "border", "4px"),
    token("radius.md", "border", "8px"),
    token("radius.pill", "border", "9999px"),
    token("color.bg", "color", "var(--background)"),
    token("color.fg", "color", "var(--foreground)"),
    token("color.accent", "color", "var(--accent)", "Contrast must be measured against backgrounds; not pre-verified."),
    token("color.danger", "color", "var(--danger)"),
    token("elevation.1", "elevation", "0 1px 2px rgba(0,0,0,0.08)"),
    token("elevation.2", "elevation", "0 8px 24px rgba(0,0,0,0.12)"),
    token("motion.duration.fast", "motion", "120ms"),
    token("motion.duration.base", "motion", "200ms"),
    token("motion.reduced", "motion", "respect prefers-reduced-motion"),
    token("focus.ring", "accessibility", "2px solid currentColor; 2px offset", "Keyboard focus must stay visible in every theme."),
    token("target.min", "accessibility", "44x44px"),
  ];

  const wireframes: DesignSpec["wireframes"] = [];
  if (signals.ui) {
    wireframes.push({
      id: "wf-overview",
      name: "Primary overview",
      viewport: "desktop",
      purpose: "Orient the user, show current state, and expose the primary action.",
      states: ["loading", "empty", "error", "success", "unauthorized"],
    });
    wireframes.push({
      id: "wf-overview-mobile",
      name: "Primary overview (mobile)",
      viewport: "mobile",
      purpose: "Single-column overview with a persistent primary action.",
      states: ["loading", "empty", "error", "success"],
    });
  }
  if (signals.auth) {
    wireframes.push({
      id: "wf-auth",
      name: "Sign in and account recovery",
      viewport: "desktop",
      purpose: "Authenticate without leaking account existence.",
      states: ["idle", "submitting", "invalid", "locked", "recovery"],
    });
  }
  if (signals.payments) {
    wireframes.push({
      id: "wf-billing",
      name: "Plan selection and invoices",
      viewport: "desktop",
      purpose: "Explain pricing, show renewal terms, and surface failure recovery.",
      states: ["loading", "active", "past_due", "canceled", "error"],
    });
  }
  if (signals.data) {
    wireframes.push({
      id: "wf-records",
      name: "Record list and detail",
      viewport: "desktop",
      purpose: "Find, inspect, and change records with provenance.",
      states: ["loading", "empty", "filtered_empty", "error", "success"],
    });
  }
  if (wireframes.length === 0) {
    wireframes.push({
      id: "wf-core",
      name: "Core flow",
      viewport: "desktop",
      purpose: "Smallest complete user flow.",
      states: ["loading", "empty", "error", "success"],
    });
  }

  const recommendationNote = recommendation.technologies.some((tech) => tech.category === "frontend")
    ? "Frontend framework detected; map tokens to its theming layer."
    : "No frontend detected; tokens remain portable design constraints.";

  return {
    id: `design-${vision.id}`,
    version: 1,
    visionRef: vision.id,
    tokens: [...tokens, token("note.recommendation", "component", recommendationNote)],
    wireframes,
    createdAt: now,
    updatedAt: now,
  };
}

export function designToMarkdown(spec: DesignSpec): string {
  const lines: string[] = [`# Design spec ${spec.id}`, "", `Vision: ${spec.visionRef}`, "", "## Tokens", ""];
  for (const item of spec.tokens) lines.push(`- ${item.name} (${item.category}): ${item.value}${item.notes ? ` — ${item.notes}` : ""}`);
  lines.push("", "## Wireframes", "");
  for (const wireframe of spec.wireframes) {
    lines.push(`### ${wireframe.name} (${wireframe.viewport})`, "", wireframe.purpose, "", `States: ${wireframe.states.join(", ")}`, "");
  }
  return lines.join("\n");
}
