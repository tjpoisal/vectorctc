import {
  INTELLIGENCE_SCHEMA_VERSION,
  StoreEnvelopeSchema,
  type StoreEnvelope,
} from "./schemas.js";

export class SchemaVersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaVersionError";
  }
}

type RawRecord = Record<string, unknown>;

function isRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: RawRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function migrateV0ToV1(raw: RawRecord): RawRecord {
  const kind = typeof raw.kind === "string" ? raw.kind : "unknown";
  const data = hasOwn(raw, "data") ? raw.data : raw;
  const id =
    typeof raw.id === "string"
      ? raw.id
      : isRecord(data) && typeof data.id === "string"
        ? data.id
        : "unknown";
  const version = typeof raw.version === "number" ? raw.version : 1;
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString();
  return { schemaVersion: 1, kind, id, version, updatedAt, data };
}

export function migrateEnvelope(input: unknown): StoreEnvelope {
  if (!isRecord(input)) {
    throw new SchemaVersionError("Stored record is not an object.");
  }
  const version = typeof input.schemaVersion === "number" ? input.schemaVersion : 0;
  if (version > INTELLIGENCE_SCHEMA_VERSION) {
    throw new SchemaVersionError(
      `Stored schemaVersion ${version} is newer than supported ${INTELLIGENCE_SCHEMA_VERSION}. Upgrade Vector CTC.`,
    );
  }
  let current: RawRecord = input;
  if (version < 1) current = migrateV0ToV1(input);
  const parsed = StoreEnvelopeSchema.safeParse(current);
  if (!parsed.success) {
    throw new SchemaVersionError(
      `Stored record failed envelope validation: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }
  return parsed.data;
}
