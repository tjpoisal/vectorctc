import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { normalizeRelative } from "../paths.js";

export interface WriteEvidence {
  protocol: "ctc.write-evidence.v1";
  transactionId: string;
  beforeSha256: string | null;
  afterSha256: string;
  bytes: number;
  verified: true;
  /** Content was verified, but a transaction resource needs manual cleanup. */
  cleanupWarnings?: string[];
}

export class WriteCommitError extends Error {
  constructor(message: string, readonly written: boolean) {
    super(message);
    this.name = "WriteCommitError";
  }
}

const hash = (content: string): string => createHash("sha256").update(content).digest("hex");
export function snapshot(root: string, relative: string): string | null {
  normalizeRelative(root, relative);
  try { return fs.readFileSync(path.join(root, relative), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function assertUnchanged(root: string, relative: string, before: string | null): void {
  normalizeRelative(root, relative);
  let bytes: Buffer | null;
  try { bytes = fs.readFileSync(path.join(root, relative)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    bytes = null;
  }
  const unchanged = before === null ? bytes === null : bytes?.equals(Buffer.from(before, "utf8"));
  if (!unchanged) throw new Error("STALE_WRITE: target bytes changed since gate evaluation; re-read and retry");
}

function stageContent(staged: string, target: string, before: string | null, content: string): void {
  const mode = before === null ? 0o666 & ~process.umask() : fs.statSync(target).mode & 0o777;
  // Keep unpublished source private while writing, independent of target permissions.
  const fd = fs.openSync(staged, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content, "utf8");
    if (!fs.readFileSync(staged).equals(Buffer.from(content, "utf8"))) throw new Error("Staged content verification failed");
    fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

function cleanupTransaction(staged: string, lock: string, lockFd: number): string[] {
  const warnings: string[] = [];
  const attempt = (cleanup: () => void): void => {
    try { cleanup(); }
    catch (error) { warnings.push(error instanceof Error ? error.message : String(error)); }
  };
  attempt(() => fs.rmSync(staged, { force: true }));
  attempt(() => fs.closeSync(lockFd));
  attempt(() => fs.rmSync(lock, { force: true }));
  return warnings;
}

function transactionResources(root: string, relative: string, content: string) {
  normalizeRelative(root, relative);
  if (Buffer.from(content, "utf8").toString("utf8") !== content) throw new WriteCommitError("Content is not lossless UTF-8", false);
  const target = path.join(root, relative);
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const lock = path.join(parent, `.ctc-${hash(relative).slice(0, 24)}.lock`);
  const transactionId = randomUUID();
  const staged = path.join(parent, `.ctc-${transactionId}.stage`);
  const lockFd = fs.openSync(lock, "wx", 0o600);
  return { target, lock, transactionId, staged, lockFd };
}

/** Single-file commit. Cooperating CTC writers serialize; external filesystem races remain possible. */
export function commitStaged(root: string, relative: string, before: string | null, content: string): WriteEvidence {
  const { target, lock, transactionId, staged, lockFd } = transactionResources(root, relative, content);
  let written = false;
  let evidence: WriteEvidence;
  let cleanupWarnings: string[];
  try {
    assertUnchanged(root, relative, before);
    stageContent(staged, target, before, content);
    assertUnchanged(root, relative, before);
    fs.renameSync(staged, target);
    written = true;
    if (snapshot(root, relative) !== content) throw new Error("Post-commit verification failed; inspect target before retrying");
    evidence = { protocol: "ctc.write-evidence.v1", transactionId, beforeSha256: before === null ? null : hash(before), afterSha256: hash(content), bytes: Buffer.byteLength(content), verified: true };
  } catch (error) {
    throw new WriteCommitError(error instanceof Error ? error.message : String(error), written);
  } finally { cleanupWarnings = cleanupTransaction(staged, lock, lockFd); }
  if (cleanupWarnings.length) evidence.cleanupWarnings = cleanupWarnings;
  return evidence;
}
