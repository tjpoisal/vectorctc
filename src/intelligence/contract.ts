import fs from "node:fs";
import path from "node:path";

import { matchesAny, pathMatches } from "../engine/match.js";
import type { ChangeContract } from "./schemas.js";
import { resolveInside } from "./store.js";

export type MutatingOperation = "write" | "patch" | "delete";

export const DEFAULT_PROTECTED_GLOBS: readonly string[] = [
  ".git/**",
  ".ctc/**",
  "ctc.config.json",
  ".env",
  ".env.*",
  "**/.env",
  "**/.env.*",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "node_modules/**",
  "dist/**",
  "coverage/**",
  "**/*.pem",
  "**/*.key",
  "**/id_rsa",
];

export interface ContractViolation {
  code: string;
  message: string;
}

export interface ChangeDecision {
  allowed: boolean;
  operation: MutatingOperation;
  relativePath: string;
  resolvedPath: string | null;
  violations: ContractViolation[];
}

export interface EvaluateChangeInput {
  root: string;
  contract: ChangeContract;
  relativePath: string;
  operation: MutatingOperation;
  now?: Date;
}

function realRoot(root: string): string {
  try {
    return fs.realpathSync(path.resolve(root));
  } catch {
    return path.resolve(root);
  }
}

function nearestExistingRealPath(absolute: string): string | null {
  let current = absolute;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  try {
    return fs.realpathSync(current);
  } catch {
    return null;
  }
}

function symlinkEscape(root: string, absolute: string): boolean {
  const base = realRoot(root);
  const real = nearestExistingRealPath(absolute);
  if (!real) return false;
  return real !== base && !real.startsWith(`${base}${path.sep}`);
}

export function evaluateChange(input: EvaluateChangeInput): ChangeDecision {
  const { contract, relativePath, operation } = input;
  const violations: ContractViolation[] = [];
  const add = (code: string, message: string): void => {
    violations.push({ code, message });
  };

  let resolvedPath: string | null = null;
  try {
    resolvedPath = resolveInside(input.root, relativePath);
  } catch (error) {
    add("PATH_ESCAPE", error instanceof Error ? error.message : String(error));
  }

  if (!contract.allowedOperations.includes(operation)) {
    add("OPERATION_NOT_ALLOWED", `Contract '${contract.contractId}' does not allow '${operation}'.`);
  }
  if (contract.approvalStatus !== "approved") {
    add("CONTRACT_NOT_APPROVED", `Contract '${contract.contractId}' is '${contract.approvalStatus}', not 'approved'.`);
  }
  if (contract.expiresAt) {
    const now = input.now ?? new Date();
    if (Number.isNaN(new Date(contract.expiresAt).getTime())) {
      add("CONTRACT_EXPIRED", `Contract '${contract.contractId}' has an invalid expiresAt '${contract.expiresAt}'.`);
    } else if (new Date(contract.expiresAt).getTime() < now.getTime()) {
      add("CONTRACT_EXPIRED", `Contract '${contract.contractId}' expired at ${contract.expiresAt}.`);
    }
  }
  if (!contract.allowedGlobs.some((pattern) => pathMatches(relativePath, pattern))) {
    add("OUTSIDE_SCOPE", `'${relativePath}' is outside allowedGlobs: ${contract.allowedGlobs.join(", ")}.`);
  }
  const protectedHit = matchesAny(relativePath, [...DEFAULT_PROTECTED_GLOBS, ...contract.protectedGlobs]);
  if (protectedHit) {
    add("PROTECTED_PATH", `'${relativePath}' is protected by '${protectedHit}'.`);
  }
  if (resolvedPath && symlinkEscape(input.root, resolvedPath)) {
    add("SYMLINK_ESCAPE", `'${relativePath}' resolves outside the project root.`);
  }

  return {
    allowed: violations.length === 0,
    operation,
    relativePath,
    resolvedPath,
    violations,
  };
}

const SHELL_WRITE_INDICATORS: Array<{ name: string; pattern: RegExp }> = [
  { name: "output redirection", pattern: /(^|[^>])>(?!>)/ },
  { name: "append redirection", pattern: />>/ },
  { name: "in-place edit", pattern: /\b(sed|perl)\b[^\n]*\s-i\b/ },
  { name: "file removal", pattern: /\brm\b|\brmdir\b|\bmv\b/ },
  { name: "git rewrite", pattern: /\bgit\s+(checkout|reset|clean|rebase|stash)\b/ },
  { name: "package install", pattern: /\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove)\b/ },
  { name: "find exec", pattern: /\bfind\b[^\n]*-exec\b/ },
];

export function shellWriteIndicators(command: string): string[] {
  return SHELL_WRITE_INDICATORS.filter(({ pattern }) => pattern.test(command)).map(({ name }) => name);
}
