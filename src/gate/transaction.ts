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

/** Single-file commit. Cooperating CTC writers serialize; external filesystem races remain possible. */
export function commitStaged(root: string, relative: string, before: string | null, content: string): WriteEvidence {
  normalizeRelative(root, relative);
  const target = path.join(root, relative);
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const lock = path.join(parent, `.ctc-${hash(relative).slice(0, 24)}.lock`);
  const transactionId = randomUUID();
  const staged = path.join(parent, `.ctc-${transactionId}.stage`);
  // Never remove a lock owned by another process, including after a crash.
  const lockFd = fs.openSync(lock, "wx", 0o600);
  try {
    normalizeRelative(root, relative);
    if (snapshot(root, relative) !== before) throw new Error("STALE_WRITE: target changed since gate evaluation; re-read and retry");
    const mode = before === null ? 0o666 : fs.statSync(target).mode & 0o777;
    const fd = fs.openSync(staged, "wx", mode);
    try {
      fs.writeFileSync(fd, content, "utf8");
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (fs.readFileSync(staged, "utf8") !== content) throw new Error("Staged content verification failed");
    normalizeRelative(root, relative);
    if (snapshot(root, relative) !== before) throw new Error("STALE_WRITE: target changed before commit");
    fs.renameSync(staged, target);
    if (snapshot(root, relative) !== content) throw new Error("Post-commit verification failed; inspect target before retrying");
    return { protocol: "ctc.write-evidence.v1", transactionId, beforeSha256: before === null ? null : hash(before), afterSha256: hash(content), bytes: Buffer.byteLength(content), verified: true };
  } finally {
    fs.rmSync(staged, { force: true });
    fs.closeSync(lockFd);
    fs.rmSync(lock, { force: true });
  }
}
