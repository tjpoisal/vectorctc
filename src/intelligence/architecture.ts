import type { ArchitectureDecision, ProjectVision, TechnologySelection } from "./schemas.js";
import { analyzeRequirements, discoveryQuestions, visionSignals, type DiscoveryQuestion } from "./discovery.js";

export interface RegistryEntry {
  id: string;
  name: string;
  category: string;
  license: string;
  notes: string;
  alternatives: string[];
  signals: RegExp[];
  priority: number;
  requires?: "web" | "api" | "data" | "auth" | "payments" | "realtime" | "mobile" | "ai";
  npmPackage?: string | null;
}

export const TECHNOLOGY_REGISTRY: readonly RegistryEntry[] = [
  {
    id: "typescript",
    name: "TypeScript",
    category: "language",
    license: "Apache-2.0",
    notes: "Default language. Registry entry only; confirm current release before pinning.",
    alternatives: ["JavaScript", "Python", "Go", "Rust"],
    signals: [/typescript|javascript|\bjs\b|\bts\b/i],
    priority: 0,
    npmPackage: "typescript",
  },
  {
    id: "python",
    name: "Python",
    category: "language",
    license: "PSF-2.0",
    notes: "Preferred when the project declares Python. Registry entry only.",
    alternatives: ["TypeScript", "Go"],
    signals: [/\bpython\b/i],
    priority: 1,
    npmPackage: null,
  },
  {
    id: "go",
    name: "Go",
    category: "language",
    license: "BSD-3-Clause",
    notes: "Preferred when the project declares Go. Registry entry only.",
    alternatives: ["TypeScript", "Rust"],
    signals: [/\bgolang\b|\bgo\b/i],
    priority: 1,
    npmPackage: null,
  },
  {
    id: "rust",
    name: "Rust",
    category: "language",
    license: "MIT OR Apache-2.0",
    notes: "Preferred when the project declares Rust. Registry entry only.",
    alternatives: ["Go", "C++"],
    signals: [/\brust\b/i],
    priority: 1,
    npmPackage: null,
  },
  {
    id: "java",
    name: "Java",
    category: "language",
    license: "GPL-2.0-with-classpath-exception",
    notes: "Preferred when the project declares Java. Registry entry only.",
    alternatives: ["Kotlin", "C#/.NET"],
    signals: [/\bjava\b(?!script)/i],
    priority: 1,
    npmPackage: null,
  },
  {
    id: "csharp",
    name: "C#/.NET",
    category: "language",
    license: "MIT",
    notes: "Preferred when the project declares C# or .NET. Registry entry only.",
    alternatives: ["Java", "F#"],
    signals: [/\bc#|\.net\b/i],
    priority: 1,
    npmPackage: null,
  },
  {
    id: "ruby",
    name: "Ruby",
    category: "language",
    license: "Ruby License",
    notes: "Preferred when the project declares Ruby. Registry entry only.",
    alternatives: ["Python", "Node.js"],
    signals: [/\bruby\b/i],
    priority: 1,
    npmPackage: null,
  },
  {
    id: "php",
    name: "PHP",
    category: "language",
    license: "PHP License",
    notes: "Preferred when the project declares PHP. Registry entry only.",
    alternatives: ["Node.js", "Python"],
    signals: [/\bphp\b/i],
    priority: 1,
    npmPackage: null,
  },
  {
    id: "nextjs",
    name: "Next.js",
    category: "frontend",
    license: "MIT",
    notes: "Full-stack React framework for web interfaces. Confirm version and hosting model.",
    alternatives: ["Remix", "SvelteKit", "Vite + React"],
    signals: [/\bweb app\b|\bdashboard\b|\bwebsite\b|\bsaas\b|\bfrontend\b|\bui\b/i],
    priority: 0,
    npmPackage: "next",
    requires: "web",
  },
  {
    id: "react",
    name: "React",
    category: "frontend",
    license: "MIT",
    notes: "Component library for interfaces. Alternative to the selected framework.",
    alternatives: ["Vue", "Svelte"],
    signals: [/\breact\b|\bcomponents?\b/i],
    priority: 1,
    npmPackage: "react",
    requires: "web",
  },
  {
    id: "node",
    name: "Node.js",
    category: "runtime",
    license: "MIT",
    notes: "Default server runtime when no other runtime is declared.",
    alternatives: ["Bun", "Deno"],
    signals: [/\bnode\b|\bnpm\b|\bjavascript\b|\btypescript\b/i],
    priority: 5,
    npmPackage: null,
  },
  {
    id: "fastify",
    name: "Fastify",
    category: "backend",
    license: "MIT",
    notes: "HTTP API framework. Registry entry only.",
    alternatives: ["Express", "Hono", "NestJS"],
    signals: [/\bapi\b|\bbackend\b|\bserver\b|\bendpoint/i],
    priority: 0,
    npmPackage: "fastify",
    requires: "api",
  },
  {
    id: "postgres",
    name: "PostgreSQL",
    category: "database",
    license: "PostgreSQL License",
    notes: "Relational store for multi-user persistence. Registry entry only.",
    alternatives: ["SQLite", "MySQL", "DynamoDB"],
    signals: [/\bdatabase\b|\bpersist|\bstorage\b|\brecords?\b|\bmulti[- ]?user\b|\bhistory\b/i],
    priority: 0,
    npmPackage: null,
    requires: "data",
  },
  {
    id: "sqlite",
    name: "SQLite",
    category: "database",
    license: "Public Domain",
    notes: "Local-first store when the project declares offline or single-user use.",
    alternatives: ["PostgreSQL", "DuckDB"],
    signals: [/\boffline\b|\blocal[- ]first\b|\bsingle[- ]user\b|\bdesktop\b/i],
    priority: 1,
    npmPackage: null,
    requires: "data",
  },
  {
    id: "prisma",
    name: "Prisma",
    category: "orm",
    license: "Apache-2.0",
    notes: "Typed data access layer. Registry entry only.",
    alternatives: ["Drizzle", "Kysely", "raw SQL"],
    signals: [/\bpostgres\b|\bdatabase\b|\bschema\b|\bmigration/i],
    priority: 2,
    npmPackage: "prisma",
    requires: "data",
  },
  {
    id: "authjs",
    name: "Auth.js",
    category: "auth",
    license: "ISC",
    notes: "Authentication for web apps. Registry entry only; review provider and session model.",
    alternatives: ["Clerk", "Supabase Auth", "custom OIDC"],
    signals: [/\bauth\b|\blogin\b|\bsign[- ]?in\b|\baccount\b|\bsso\b|\boauth\b/i],
    priority: 0,
    npmPackage: "next-auth",
    requires: "auth",
  },
  {
    id: "stripe",
    name: "Stripe",
    category: "payments",
    license: "Proprietary service",
    notes: "Payment processing. Registry entry only; pricing, tax, and compliance are unverified.",
    alternatives: ["Paddle", "Lemon Squeezy"],
    signals: [/\bpayment\b|\bbilling\b|\bsubscription\b|\bcheckout\b|\bmonetiz/i],
    priority: 0,
    npmPackage: "stripe",
    requires: "payments",
  },
  {
    id: "vitest",
    name: "Vitest",
    category: "testing",
    license: "MIT",
    notes: "Default unit test runner. Registry entry only.",
    alternatives: ["Jest", "node:test"],
    signals: [/\btest\b|\bunit\b|\bvitest\b|\bjest\b/i],
    priority: 9,
    npmPackage: "vitest",
  },
  {
    id: "playwright",
    name: "Playwright",
    category: "e2e",
    license: "Apache-2.0",
    notes: "Browser end-to-end verification for web interfaces. Registry entry only.",
    alternatives: ["Cypress"],
    signals: [/\be2e\b|\bbrowser\b|\bweb app\b|\bdashboard\b|\bui\b/i],
    priority: 10,
    npmPackage: "playwright",
    requires: "web",
  },
  {
    id: "opentelemetry",
    name: "OpenTelemetry",
    category: "observability",
    license: "Apache-2.0",
    notes: "Traces, metrics, and logs. Registry entry only.",
    alternatives: ["vendor SDK"],
    signals: [/\bobservab|\btrac(e|ing)\b|\bmetrics\b|\bmonitor/i],
    priority: 10,
    npmPackage: "@opentelemetry/api",
  },
  {
    id: "pgvector",
    name: "pgvector",
    category: "search",
    license: "PostgreSQL License",
    notes: "Vector search on PostgreSQL. Registry entry only.",
    alternatives: ["Qdrant", "Pinecone", "in-memory index"],
    signals: [/\bembedding|\bvector\b|\bsemantic search\b|\bai\b|\bllm\b/i],
    priority: 3,
    npmPackage: null,
    requires: "ai",
  },
  {
    id: "websocket",
    name: "WebSocket",
    category: "realtime",
    license: "MIT",
    notes: "Realtime transport. Registry entry only; conflict handling must be specified.",
    alternatives: ["Server-Sent Events", "Ably", "Pusher"],
    signals: [/\brealtime\b|\breal[- ]time\b|\bwebsocket\b|\bcollaborat/i],
    priority: 0,
    npmPackage: "ws",
    requires: "realtime",
  },
  {
    id: "expo",
    name: "Expo",
    category: "mobile",
    license: "MIT",
    notes: "React Native tooling for mobile. Registry entry only.",
    alternatives: ["React Native CLI", "native Swift/Kotlin", "Flutter"],
    signals: [/\bmobile\b|\bios\b|\bandroid\b|\bapp store\b/i],
    priority: 0,
    npmPackage: "expo",
    requires: "mobile",
  },
];

export interface ArchitectureRecommendation {
  decisions: ArchitectureDecision[];
  technologies: TechnologySelection[];
  questions: DiscoveryQuestion[];
  needsDiscovery: boolean;
  verifiedCount: number;
  unverifiedCount: number;
  gaps: string[];
}

function tokenizeSelection(entry: RegistryEntry): TechnologySelection {
  return {
    id: entry.id,
    name: entry.name,
    category: entry.category,
    version: "",
    verified: false,
    license: entry.license,
    notes: entry.notes,
    alternatives: [...entry.alternatives],
  };
}

function declaredLanguages(vision: ProjectVision): string[] {
  const text = `${vision.preferredImplementation} ${vision.rawIdea}`.toLowerCase();
  const found: string[] = [];
  for (const [id, pattern] of [
    ["python", /\bpython\b/],
    ["go", /\bgolang\b|(^|\s)go(\s|$)/],
    ["rust", /\brust\b/],
    ["java", /\bjava\b(?!script)/],
    ["csharp", /\bc#|\.net\b/],
    ["ruby", /\bruby\b/],
    ["php", /\bphp\b/],
  ] as const) {
    if (pattern.test(text)) found.push(id);
  }
  return found;
}

const REQUIRES_SIGNAL: Record<NonNullable<RegistryEntry["requires"]>, keyof ReturnType<typeof visionSignals>> = {
  web: "ui",
  api: "api",
  data: "data",
  auth: "auth",
  payments: "payments",
  realtime: "realtime",
  mobile: "mobile",
  ai: "ai",
};

export function recommendArchitecture(vision: ProjectVision): ArchitectureRecommendation {
  const signals = visionSignals(vision);
  const analysis = analyzeRequirements(vision);
  const questions = discoveryQuestions(vision);
  const needsDiscovery =
    vision.requirements.length === 0 &&
    vision.outcomes.length === 0 &&
    vision.rawIdea.trim().length === 0;
  if (needsDiscovery) {
    return { decisions: [], technologies: [], questions, needsDiscovery: true, verifiedCount: 0, unverifiedCount: 0, gaps: [] };
  }

  const selected = new Map<string, RegistryEntry>();
  const declared = new Set(declaredLanguages(vision));

  const languageIds = new Set(["typescript", "python", "go", "rust", "java", "csharp", "ruby", "php"]);
  if (declared.size > 0) {
    for (const id of declared) {
      const entry = TECHNOLOGY_REGISTRY.find((candidate) => candidate.id === id);
      if (entry) selected.set(entry.category, entry);
    }
  } else {
    const typescript = TECHNOLOGY_REGISTRY.find((candidate) => candidate.id === "typescript");
    if (typescript) selected.set("language", typescript);
  }

  const text = visionText(vision);
  if (/\boffline\b|\blocal[- ]first\b|\bsingle[- ]user\b/i.test(text)) {
    const sqlite = TECHNOLOGY_REGISTRY.find((candidate) => candidate.id === "sqlite");
    if (sqlite) selected.set("database", sqlite);
  }

  const ordered = [...TECHNOLOGY_REGISTRY].sort((a, b) => a.priority - b.priority);
  for (const entry of ordered) {
    if (languageIds.has(entry.id)) continue;
    if (selected.has(entry.category)) continue;
    if (entry.requires && !signals[REQUIRES_SIGNAL[entry.requires]]) continue;
    if (entry.signals.some((pattern) => pattern.test(text))) {
      selected.set(entry.category, entry);
    }
  }

  if (!selected.has("language")) {
    const typescript = TECHNOLOGY_REGISTRY.find((candidate) => candidate.id === "typescript");
    if (typescript) selected.set("language", typescript);
  }
  const hasTesting = [...selected.values()].some((entry) => entry.category === "testing");
  if (!hasTesting) {
    const vitest = TECHNOLOGY_REGISTRY.find((candidate) => candidate.id === "vitest");
    if (vitest) selected.set("testing", vitest);
  }

  const technologies = [...selected.values()].map(tokenizeSelection);
  const byCategory = new Map<string, TechnologySelection[]>();
  for (const tech of technologies) {
    const list = byCategory.get(tech.category) ?? [];
    list.push(tech);
    byCategory.set(tech.category, list);
  }

  const decisions: ArchitectureDecision[] = [];
  for (const [category, techs] of byCategory) {
    const names = techs.map((tech) => tech.name).join(", ");
    const alternatives = techs.flatMap((tech) => tech.alternatives);
    decisions.push({
      id: `adr-${category}`,
      title: `${category[0]?.toUpperCase() ?? ""}${category.slice(1)} selection`,
      status: "proposed",
      context: visionSummary(vision),
      decision: `Use ${names} for the ${category} concern unless an existing constraint overrides it.`,
      consequences: `Pins the ${category} concern. Every entry in the registry is unverified; run 'ctc intelligence verify' to check npm licenses, resolved versions, and advisories before pinning.`,
      alternatives: [...new Set(alternatives)].slice(0, 6),
      technologies: techs,
      supersedes: null,
    });
  }

  const gaps: string[] = [];
  if (signals.auth && !technologies.some((tech) => tech.category === "auth")) gaps.push("Authentication is needed but no option was selected.");
  if (signals.payments && !technologies.some((tech) => tech.category === "payments")) gaps.push("Payments are needed but no option was selected.");
  if (signals.ui && !technologies.some((tech) => tech.category === "frontend")) gaps.push("A user interface is implied but no frontend was selected.");
  if (signals.data && !technologies.some((tech) => tech.category === "database")) gaps.push("Persistence is implied but no database was selected.");
  for (const contradiction of analysis.contradictions) gaps.push(`Contradiction: ${contradiction}`);
  for (const omission of analysis.omissions) gaps.push(`Omission: ${omission}`);

  return {
    decisions,
    technologies,
    questions,
    needsDiscovery: false,
    verifiedCount: technologies.filter((tech) => tech.verified).length,
    unverifiedCount: technologies.filter((tech) => !tech.verified).length,
    gaps,
  };
}

function visionText(vision: ProjectVision): string {
  return [vision.title, vision.rawIdea, vision.preferredImplementation, ...vision.outcomes, ...vision.requirements.map((item) => item.text)].join(" ");
}

function visionSummary(vision: ProjectVision): string {
  const musts = vision.requirements.filter((requirement) => requirement.priority === "must");
  return `${vision.title}. ${musts.length} must requirement(s), ${vision.outcomes.length} outcome(s).`;
}
