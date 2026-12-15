import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import type { ZodType } from "zod";

import { ensureDir } from "../paths.js";
import { migrateEnvelope } from "./migrations.js";
import {
  AuditEventSchema,
  INTELLIGENCE_SCHEMA_VERSION,
  StoreEnvelopeSchema,
  type AuditEvent,
  type StoreEnvelope,
} from "./schemas.js";

export const STORE_DIR = ".ctc/intelligence";

export const STORE_KINDS = [
  "vision",
  "architecture",
  "blueprint",
  "design",
  "flightplan",
  "contract",
  "approval",
  "evidence",
  "audit",
  "risk",
  "release",
] as const;

export type StoreKind = (typeof STORE_KINDS)[number];

export class StorePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorePathError";
  }
}

export class SecretStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretStorageError";
  }
}

export class ConcurrentWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConcurrentWriteError";
  }
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

const SECRET_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "OpenAI-style key", pattern: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "Unimatrix key", pattern: /\bumx_[A-Za-z0-9]{16,}\b/ },
  { name: "bearer token", pattern: /\bBearer\s+[A-Za-z0-9._-]{24,}\b/ },
];

export function assertSafeSegment(value: string, label: string): string {
  if (!SEGMENT.test(value) || value === "." || value === "..") {
    throw new StorePathError(`Invalid ${label} '${value}'. Use letters, numbers, dot, dash, or underscore.`);
  }
  return value;
}

export function resolveInside(root: string, relativePath: string): string {
  if (relativePath.includes("\u0000")) throw new StorePathError("Path contains a null byte.");
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || path.isAbsolute(normalized)) {
    throw new StorePathError(`Path '${relativePath}' must be repo-relative.`);
  }
  if (normalized.split("/").includes("..")) {
    throw new StorePathError(`Path '${relativePath}' escapes the project root.`);
  }
  const base = path.resolve(root);
  const target = path.resolve(base, normalized);
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
    throw new StorePathError(`Path '${relativePath}' escapes the project root.`);
  }
  return target;
}

export function assertNoPlaintextSecrets(value: unknown): void {
  const serialized = JSON.stringify(value);
  for (const { name, pattern } of SECRET_PATTERNS) {
    if (pattern.test(serialized)) {
      throw new SecretStorageError(`Refusing to persist what looks like a ${name}. Keep credentials in the environment.`);
    }
  }
}

function writeAtomic(file: string, value: unknown): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

export class IntelligenceStore {
  readonly root: string;
  readonly dir: string;

  constructor(root: string) {
    this.root = path.resolve(root);
    this.dir = path.join(this.root, STORE_DIR);
  }

  private fileFor(kind: StoreKind, id: string): string {
    assertSafeSegment(id, "id");
    if (!STORE_KINDS.includes(kind)) throw new StorePathError(`Unknown store kind '${kind}'.`);
    return path.join(this.dir, kind, `${id}.json`);
  }

  private readEnvelope(kind: StoreKind, id: string): StoreEnvelope | null {
    const file = this.fileFor(kind, id);
    if (!fs.existsSync(file)) return null;
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    const envelope = migrateEnvelope(raw);
    if (envelope.kind !== kind) {
      throw new StorePathError(`Stored kind '${envelope.kind}' does not match '${kind}'.`);
    }
    return envelope;
  }

  save<T>(
    kind: StoreKind,
    id: string,
    schema: ZodType<T>,
    data: T,
    options: { expectedVersion?: number } = {},
  ): StoreEnvelope {
    assertSafeSegment(id, "id");
    assertNoPlaintextSecrets(data);
    const parsed = schema.parse(data);
    const existing = this.readEnvelope(kind, id);
    if (options.expectedVersion !== undefined && (existing?.version ?? 0) !== options.expectedVersion) {
      throw new ConcurrentWriteError(
        `Expected version ${options.expectedVersion} for ${kind}/${id}, found ${existing?.version ?? 0}.`,
      );
    }
    const version = (existing?.version ?? 0) + 1;
    const envelope: StoreEnvelope = StoreEnvelopeSchema.parse({
      schemaVersion: INTELLIGENCE_SCHEMA_VERSION,
      kind,
      id,
      version,
      updatedAt: new Date().toISOString(),
      data: parsed,
    });
    writeAtomic(this.fileFor(kind, id), envelope);
    return envelope;
  }

  load<T>(kind: StoreKind, id: string, schema: ZodType<T>): T | null {
    const envelope = this.readEnvelope(kind, id);
    if (!envelope) return null;
    return schema.parse(envelope.data);
  }

  listIds(kind: StoreKind): string[] {
    const dir = path.join(this.dir, kind);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .sort();
  }

  list<T>(kind: StoreKind, schema: ZodType<T>): T[] {
    return this.listIds(kind)
      .map((id) => this.load(kind, id, schema))
      .filter((value): value is T => value !== null);
  }

  remove(kind: StoreKind, id: string): boolean {
    const file = this.fileFor(kind, id);
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file);
    return true;
  }

  appendAudit(event: AuditEvent): AuditEvent {
    const parsed = AuditEventSchema.parse(event);
    this.save("audit", parsed.id, AuditEventSchema, parsed);
    return parsed;
  }

  recordAudit(input: Omit<AuditEvent, "id" | "ts"> & { id?: string; ts?: string }): AuditEvent {
    return this.appendAudit({
      id: input.id ?? `audit-${Date.now()}-${randomUUID().slice(0, 8)}`,
      ts: input.ts ?? new Date().toISOString(),
      actor: input.actor,
      action: input.action,
      subject: input.subject,
      outcome: input.outcome,
      detail: input.detail,
    });
  }

  auditTrail(): AuditEvent[] {
    return this.list("audit", AuditEventSchema).sort((a, b) => a.ts.localeCompare(b.ts));
  }
}
