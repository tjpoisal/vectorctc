import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { ensureDir } from "../paths.js";
import { TECHNOLOGY_REGISTRY, type RegistryEntry } from "./architecture.js";
import type { TechnologySelection } from "./schemas.js";
import { assertSafeSegment } from "./store.js";

const NPM_REGISTRY = "https://registry.npmjs.org";
const OSV_ENDPOINT = "https://api.osv.dev/v1/query";
const USER_AGENT = "vectorctc";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_CONCURRENCY = 4;
const REGISTRY_DIR = path.join(".ctc", "intelligence", "registry");
const CACHE_SCHEMA_VERSION = 1;

export interface LookupOptions {
  timeoutMs?: number;
}

export interface VerifyTechnologyOptions extends LookupOptions {
  checkedAt?: string;
}

export interface NpmLookupResult {
  ok: boolean;
  name: string;
  resolvedVersion: string;
  license: string;
  deprecated: boolean;
  repository: string | null;
  engines?: Record<string, string>;
  tarball?: string;
  checkedAt: string;
  error?: string;
}

export interface OsvVulnerability {
  id: string;
  summary: string;
  severity: string;
  aliases: string[];
}

export interface OsvLookupResult {
  ok: boolean;
  vulnerabilities: OsvVulnerability[];
  error?: string;
}

export interface VerifyRegistryOptions {
  ids?: string[];
  offline?: boolean;
  concurrency?: number;
  timeoutMs?: number;
  now?: string;
}

export interface RegistryVerificationEntry {
  id: string;
  name: string;
  npmPackage: string | null;
  technology: TechnologySelection;
  npm: NpmLookupResult | null;
  osv: OsvLookupResult | null;
  verified: boolean;
  checkedAt: string;
  cacheAgeMs: number | null;
  offline: boolean;
  notes: string;
}

export interface RegistryVerificationSummary {
  requested: number;
  verified: number;
  failed: number;
  vulnerabilities: number;
  unknownVulnerabilities: number;
  blocked: Array<{ id: string; reason: string }>;
}

export interface VerifyRegistryResult {
  ok: boolean;
  offline: boolean;
  results: RegistryVerificationEntry[];
  summary: RegistryVerificationSummary;
  checkedAt: string;
}

interface VerificationDetails {
  technology: TechnologySelection;
  npm: NpmLookupResult | null;
  osv: OsvLookupResult | null;
  verified: boolean;
  checkedAt: string;
  notes: string;
}

interface CachedVerification {
  schemaVersion: number;
  id: string;
  name: string;
  npmPackage: string | null;
  technology: TechnologySelection;
  npm: NpmLookupResult | null;
  osv: OsvLookupResult | null;
  verified: boolean;
  checkedAt: string;
  notes: string;
}

interface FetchJsonResult {
  ok: boolean;
  status: number;
  body: unknown;
}

interface Target {
  id: string;
  entry: RegistryEntry | null;
}

export const NPM_PACKAGE_BY_ID: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    TECHNOLOGY_REGISTRY.filter((entry) => typeof entry.npmPackage === "string" && entry.npmPackage.length > 0).map(
      (entry) => [entry.id, entry.npmPackage as string],
    ),
  ) as Record<string, string>,
);

export const NON_NPM_IDS: readonly string[] = Object.freeze(
  TECHNOLOGY_REGISTRY.filter((entry) => entry.npmPackage === null).map((entry) => entry.id),
);

export function npmPackageFor(id: string): string | null {
  return NPM_PACKAGE_BY_ID[id] ?? null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringRecord(value: unknown): Record<string, string> | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const strings: Record<string, string> = {};
  for (const [key, item] of Object.entries(record)) {
    if (typeof item === "string") strings[key] = item;
  }
  return Object.keys(strings).length > 0 ? strings : undefined;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function encodePackageName(name: string): string {
  if (name.startsWith("@")) {
    const slash = name.indexOf("/");
    if (slash > 0) {
      const scope = name.slice(0, slash);
      const pkg = name.slice(slash + 1);
      return `${scope}%2F${encodeURIComponent(pkg)}`;
    }
    return encodeURIComponent(name);
  }
  return encodeURIComponent(name);
}

async function fetchJson(url: string, init: Parameters<typeof fetch>[1], timeoutMs: number): Promise<FetchJsonResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": USER_AGENT,
      ...((init?.headers as Record<string, string> | undefined) ?? {}),
    };
    const response = await fetch(url, { ...init, headers, signal: controller.signal });
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    return { ok: response.ok, status: response.status, body };
  } catch (error) {
    throw new Error(timedOut ? `request timed out after ${timeoutMs}ms` : message(error));
  } finally {
    clearTimeout(timer);
  }
}

function resolveManifest(payload: unknown, requestedVersion?: string): Record<string, unknown> | null {
  const record = asRecord(payload);
  if (!record) return null;
  if (typeof record.version === "string" && record.version.length > 0) return record;
  const versions = asRecord(record.versions);
  if (!versions) return null;
  const tags = asRecord(record["dist-tags"]);
  const requested = requestedVersion?.trim() ?? "";
  const wanted = requested.length > 0 ? requested : asString(tags?.latest);
  if (wanted.length > 0) {
    const exact = asRecord(versions[wanted]);
    if (exact) return exact;
  }
  const latest = asString(tags?.latest);
  if (latest.length > 0) {
    const fallback = asRecord(versions[latest]);
    if (fallback) return fallback;
  }
  return null;
}

function extractLicense(manifest: Record<string, unknown>): string {
  const direct = manifest.license;
  if (typeof direct === "string") return direct.trim();
  const licenseRecord = asRecord(direct);
  if (licenseRecord && typeof licenseRecord.type === "string") return licenseRecord.type.trim();
  const licenses = manifest.licenses;
  if (Array.isArray(licenses)) {
    const parts = licenses
      .map((item) => {
        if (typeof item === "string") return item.trim();
        const record = asRecord(item);
        return record && typeof record.type === "string" ? record.type.trim() : "";
      })
      .filter((item) => item.length > 0);
    if (parts.length > 0) return parts.join(" OR ");
  }
  return "";
}

function extractRepository(manifest: Record<string, unknown>): string | null {
  const repository = manifest.repository;
  if (typeof repository === "string") return repository.trim() || null;
  const record = asRecord(repository);
  if (record && typeof record.url === "string") return record.url.trim() || null;
  return null;
}

function extractOsvSeverity(vuln: Record<string, unknown>): string {
  const databaseSpecific = asRecord(vuln.database_specific);
  const databaseSeverity = asString(databaseSpecific?.severity);
  if (databaseSeverity) return databaseSeverity;
  const ecosystemSpecific = asRecord(vuln.ecosystem_specific);
  const ecosystemSeverity = asString(ecosystemSpecific?.severity);
  if (ecosystemSeverity) return ecosystemSeverity;
  const severities = Array.isArray(vuln.severity) ? vuln.severity : [];
  for (const item of severities) {
    const record = asRecord(item);
    if (!record) continue;
    const score = asString(record.score);
    if (score) return score;
    const type = asString(record.type);
    if (type) return type;
  }
  return "unknown";
}

function toOsvVulnerability(value: unknown): OsvVulnerability | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  if (!id) return null;
  const aliases = Array.isArray(record.aliases)
    ? record.aliases.filter((alias): alias is string => typeof alias === "string")
    : [];
  return {
    id,
    summary: asString(record.summary),
    severity: extractOsvSeverity(record),
    aliases,
  };
}

export async function lookupNpmPackage(
  name: string,
  version?: string,
  options: LookupOptions = {},
): Promise<NpmLookupResult> {
  const checkedAt = new Date().toISOString();
  const base: NpmLookupResult = {
    ok: false,
    name,
    resolvedVersion: "",
    license: "",
    deprecated: false,
    repository: null,
    checkedAt,
  };
  const trimmed = name.trim();
  if (trimmed.length === 0) return { ...base, error: "Package name is empty." };
  const requestedVersion = version?.trim() ?? "";
  const suffix = requestedVersion.length > 0 ? `/${encodeURIComponent(requestedVersion)}` : "";
  const url = `${NPM_REGISTRY}/${encodePackageName(trimmed)}${suffix}`;
  let response: FetchJsonResult;
  try {
    response = await fetchJson(url, { method: "GET" }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  } catch (error) {
    return { ...base, error: `npm registry request failed: ${message(error)}` };
  }
  if (!response.ok) {
    return { ...base, error: `npm registry returned HTTP ${response.status} for ${trimmed}${suffix}.` };
  }
  const manifest = resolveManifest(response.body, requestedVersion);
  if (!manifest) {
    return { ...base, error: `npm registry response did not include a manifest for ${trimmed}.` };
  }
  const resolvedVersion = asString(manifest.version);
  const license = extractLicense(manifest);
  const repository = extractRepository(manifest);
  const deprecated = typeof manifest.deprecated === "string" ? manifest.deprecated.length > 0 : Boolean(manifest.deprecated);
  const engines = asStringRecord(manifest.engines);
  const distRecord = asRecord(manifest.dist);
  const tarball = asString(distRecord?.tarball);
  return {
    ok: true,
    name: asString(manifest.name) || trimmed,
    resolvedVersion,
    license,
    deprecated,
    repository,
    ...(engines ? { engines } : {}),
    ...(tarball ? { tarball } : {}),
    checkedAt,
  };
}

export async function lookupOsvVulnerabilities(
  name: string,
  version: string,
  options: LookupOptions = {},
): Promise<OsvLookupResult> {
  const trimmedName = name.trim();
  const trimmedVersion = version.trim();
  if (trimmedName.length === 0 || trimmedVersion.length === 0) {
    return { ok: false, vulnerabilities: [], error: "Package name and version are required for an OSV query." };
  }
  const body = JSON.stringify({ package: { name: trimmedName, ecosystem: "npm" }, version: trimmedVersion });
  let response: FetchJsonResult;
  try {
    response = await fetchJson(
      OSV_ENDPOINT,
      { method: "POST", headers: { "content-type": "application/json" }, body },
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
  } catch (error) {
    return { ok: false, vulnerabilities: [], error: `OSV request failed: ${message(error)}` };
  }
  if (!response.ok) {
    return { ok: false, vulnerabilities: [], error: `OSV returned HTTP ${response.status}.` };
  }
  const record = asRecord(response.body);
  if (!record) {
    return { ok: false, vulnerabilities: [], error: "OSV response was not a JSON object." };
  }
  const rawVulns = record.vulns;
  if (rawVulns !== undefined && !Array.isArray(rawVulns)) {
    return { ok: false, vulnerabilities: [], error: "OSV response did not contain a vulnerability list." };
  }
  const vulnerabilities = (rawVulns ?? [])
    .map(toOsvVulnerability)
    .filter((vuln): vuln is OsvVulnerability => vuln !== null);
  return { ok: true, vulnerabilities };
}

function baseSelection(entry: RegistryEntry): TechnologySelection {
  return {
    id: entry.id,
    name: entry.name,
    category: entry.category,
    version: "",
    verified: false,
    license: "",
    notes: "",
    alternatives: [...entry.alternatives],
  };
}

function unknownSelection(id: string): TechnologySelection {
  return {
    id,
    name: id,
    category: "unknown",
    version: "",
    verified: false,
    license: "",
    notes: "",
    alternatives: [],
  };
}

async function verifySelection(
  selection: TechnologySelection,
  options: VerifyTechnologyOptions = {},
): Promise<VerificationDetails> {
  const checkedAt = options.checkedAt ?? new Date().toISOString();
  const packageName = npmPackageFor(selection.id);
  if (!packageName) {
    const notes = `Not verified: no npm registry mapping for '${selection.id}' (non-npm technology). Checked ${checkedAt}.`;
    return {
      technology: { ...selection, verified: false, license: "", notes },
      npm: null,
      osv: null,
      verified: false,
      checkedAt,
      notes,
    };
  }
  const npm = await lookupNpmPackage(packageName, selection.version || undefined, options);
  if (!npm.ok) {
    const notes = `Not verified: npm lookup failed for ${packageName} (${npm.error ?? "unknown error"}). No license or vulnerability claim is made. Checked ${checkedAt}.`;
    return {
      technology: { ...selection, verified: false, license: "", notes },
      npm,
      osv: null,
      verified: false,
      checkedAt,
      notes,
    };
  }
  const hasLicense = npm.license.length > 0;
  const hasVersion = npm.resolvedVersion.length > 0;
  const verified = hasLicense && hasVersion;
  const osv = hasVersion ? await lookupOsvVulnerabilities(packageName, npm.resolvedVersion, options) : null;
  const vulnerabilityNote = osv
    ? osv.ok
      ? `vulnerabilities: ${osv.vulnerabilities.length} known advisory(ies)`
      : `vulnerabilities: unknown (OSV query failed: ${osv.error ?? "unknown error"})`
    : "vulnerabilities: unknown (no resolved version)";
  const licenseNote = hasLicense ? `license ${npm.license}` : "no license metadata";
  const versionNote = hasVersion ? `resolved ${npm.resolvedVersion}` : "no resolved version";
  const reason = verified ? "Verified via npm registry" : "Not verified";
  const missing = !hasLicense ? "license metadata missing" : "resolved version missing";
  const deprecation = npm.deprecated ? "; package is marked deprecated" : "";
  const summary = verified ? reason : `${reason}: ${missing}`;
  const notes = `${summary}. ${licenseNote}; ${versionNote}; ${vulnerabilityNote}${deprecation}. Checked ${checkedAt}.`;
  return {
    technology: {
      ...selection,
      version: hasVersion ? npm.resolvedVersion : selection.version,
      verified,
      license: hasLicense ? npm.license : "",
      notes,
    },
    npm,
    osv,
    verified,
    checkedAt,
    notes,
  };
}

export async function verifyTechnology(
  selection: TechnologySelection,
  options: VerifyTechnologyOptions = {},
): Promise<TechnologySelection> {
  const details = await verifySelection(selection, options);
  return details.technology;
}

function selectTargets(ids?: string[]): Target[] {
  if (!ids || ids.length === 0) return TECHNOLOGY_REGISTRY.map((entry) => ({ id: entry.id, entry }));
  const seen = new Set<string>();
  const targets: Target[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    targets.push({ id, entry: TECHNOLOGY_REGISTRY.find((candidate) => candidate.id === id) ?? null });
  }
  return targets;
}

function cacheFile(root: string, id: string): string {
  assertSafeSegment(id, "id");
  return path.join(root, REGISTRY_DIR, `${id}.json`);
}

function safeCacheFile(root: string, id: string): string | null {
  try {
    return cacheFile(root, id);
  } catch {
    return null;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function readCache(root: string, id: string): CachedVerification | null {
  const file = safeCacheFile(root, id);
  if (!file || !fs.existsSync(file)) return null;
  try {
    const parsed = asRecord(JSON.parse(fs.readFileSync(file, "utf8")) as unknown);
    if (!parsed) return null;
    const technology = asRecord(parsed.technology);
    if (!technology) return null;
    return parsed as unknown as CachedVerification;
  } catch {
    return null;
  }
}

function writeCache(root: string, record: RegistryVerificationEntry): void {
  const file = safeCacheFile(root, record.id);
  if (!file) return;
  const payload: CachedVerification = {
    schemaVersion: CACHE_SCHEMA_VERSION,
    id: record.id,
    name: record.name,
    npmPackage: record.npmPackage,
    technology: record.technology,
    npm: record.npm,
    osv: record.osv,
    verified: record.verified,
    checkedAt: record.checkedAt,
    notes: record.notes,
  };
  writeJsonAtomic(file, payload);
}

function formatAge(ms: number | null): string {
  if (ms === null) return "unknown";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

async function onlineEntry(
  root: string,
  target: Target,
  options: VerifyRegistryOptions,
  checkedAt: string,
): Promise<RegistryVerificationEntry> {
  const entry = target.entry;
  if (!entry) {
    const technology = unknownSelection(target.id);
    const notes = `Not verified: unknown registry technology '${target.id}'. Checked ${checkedAt}.`;
    const record: RegistryVerificationEntry = {
      id: target.id,
      name: technology.name,
      npmPackage: null,
      technology: { ...technology, notes },
      npm: null,
      osv: null,
      verified: false,
      checkedAt,
      cacheAgeMs: null,
      offline: false,
      notes,
    };
    return record;
  }
  const details = await verifySelection(baseSelection(entry), { timeoutMs: options.timeoutMs, checkedAt });
  const record: RegistryVerificationEntry = {
    id: target.id,
    name: details.technology.name,
    npmPackage: entry.npmPackage ?? null,
    technology: details.technology,
    npm: details.npm,
    osv: details.osv,
    verified: details.verified,
    checkedAt,
    cacheAgeMs: null,
    offline: false,
    notes: details.notes,
  };
  writeCache(root, record);
  return record;
}

function offlineEntry(root: string, target: Target, checkedAt: string): RegistryVerificationEntry {
  const cached = readCache(root, target.id);
  if (!cached) {
    const base = target.entry ? baseSelection(target.entry) : unknownSelection(target.id);
    const notes = `Not verified: offline mode and no cached result for '${target.id}'. No network call was made. Checked ${checkedAt}.`;
    return {
      id: target.id,
      name: base.name,
      npmPackage: target.entry?.npmPackage ?? null,
      technology: { ...base, verified: false, license: "", notes },
      npm: null,
      osv: null,
      verified: false,
      checkedAt,
      cacheAgeMs: null,
      offline: true,
      notes,
    };
  }
  const cachedMs = Date.parse(cached.checkedAt);
  const nowMs = Date.parse(checkedAt);
  const cacheAgeMs = Number.isFinite(cachedMs) && Number.isFinite(nowMs) ? Math.max(0, nowMs - cachedMs) : null;
  const baseNotes = cached.notes || cached.technology.notes || "";
  const notes = `${baseNotes} Offline mode: using cached result from ${cached.checkedAt} (age ${formatAge(cacheAgeMs)}); no network call was made.`;
  const technology: TechnologySelection = {
    ...cached.technology,
    verified: cached.verified,
    notes,
  };
  const name = cached.name || technology.name;
  return {
    id: target.id,
    name,
    npmPackage: cached.npmPackage ?? null,
    technology,
    npm: cached.npm,
    osv: cached.osv,
    verified: cached.verified,
    checkedAt,
    cacheAgeMs,
    offline: true,
    notes,
  };
}

function summarize(results: RegistryVerificationEntry[]): RegistryVerificationSummary {
  let verified = 0;
  let vulnerabilities = 0;
  let unknownVulnerabilities = 0;
  const blocked: Array<{ id: string; reason: string }> = [];
  for (const result of results) {
    if (result.verified) verified += 1;
    else blocked.push({ id: result.id, reason: result.notes });
    if (result.osv?.ok) vulnerabilities += result.osv.vulnerabilities.length;
    else unknownVulnerabilities += 1;
  }
  return {
    requested: results.length,
    verified,
    failed: results.length - verified,
    vulnerabilities,
    unknownVulnerabilities,
    blocked,
  };
}

export async function verifyRegistry(root: string, options: VerifyRegistryOptions = {}): Promise<VerifyRegistryResult> {
  const checkedAt = options.now ?? new Date().toISOString();
  const offline = options.offline === true;
  const targets = selectTargets(options.ids);
  const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, 16));
  const results: RegistryVerificationEntry[] = new Array(targets.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, Math.max(targets.length, 1)) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      const target = targets[index];
      if (!target) return;
      try {
        results[index] = offline
          ? offlineEntry(root, target, checkedAt)
          : await onlineEntry(root, target, options, checkedAt);
      } catch (error) {
        const base = target.entry ? baseSelection(target.entry) : unknownSelection(target.id);
        const notes = `Not verified: verification failed (${message(error)}). Checked ${checkedAt}.`;
        results[index] = {
          id: target.id,
          name: base.name,
          npmPackage: target.entry?.npmPackage ?? null,
          technology: { ...base, verified: false, license: "", notes },
          npm: null,
          osv: null,
          verified: false,
          checkedAt,
          cacheAgeMs: null,
          offline,
          notes,
        };
      }
    }
  });
  await Promise.all(workers);
  const summary = summarize(results);
  return { ok: summary.failed === 0, offline, results, summary, checkedAt };
}
