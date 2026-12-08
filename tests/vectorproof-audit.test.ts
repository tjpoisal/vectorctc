import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commitStaged } from "../src/gate/transaction.js";
import { FINDINGS_LOG, logDecision, readFindings, verifyChain } from "../src/telemetry/findings-log.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
describe("VectorProof audit evidence", () => {
  it("binds verified landed bytes to the signed audit chain", () => {
    vi.stubEnv("CTC_FINDINGS_LOG", "on");
    vi.stubEnv("CTC_AUDIT_HMAC_KEY", "test-only-key");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctc-proof-"));
    roots.push(root);
    const evidence = commitStaged(root, "src/a.ts", null, "export const a = 1;\n");
    const base = { file: "src/a.ts", decision: "cleared" as const, surface: "write", taskId: "task-1", sessionId: null, actor: "test", ms: null, findings: [] };
    expect(logDecision(root, base)).not.toBeNull();
    expect(logDecision(root, { ...base, writeEvidence: evidence, planSha256: "a".repeat(64) })).not.toBeNull();
    expect(readFindings(root)[1]?.writeEvidence).toEqual(evidence);
    expect(verifyChain(root)).toMatchObject({ ok: true, records: 2, signed: 2 });
    const file = path.join(root, FINDINGS_LOG);
    const changed = fs.readFileSync(file, "utf8").replace(evidence.afterSha256, "b".repeat(64));
    fs.writeFileSync(file, changed);
    expect(verifyChain(root)).toMatchObject({ ok: false, brokenAt: 2 });
  });
});
