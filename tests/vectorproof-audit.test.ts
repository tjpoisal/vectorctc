import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proposeWrite, reviewWrite } from "../src/engine/runway-gate.js";
import { applyWrite } from "../src/gate/apply.js";
import { makeProject, removeProject, cleanSource } from "./helpers.js";
import { plan } from "./v04-helpers.js";
import { commitStaged } from "../src/gate/transaction.js";
import { FINDINGS_LOG, logDecision, readFindings, verifyChain } from "../src/telemetry/findings-log.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) removeProject(root);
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


describe("public write APIs bind landed evidence", () => {
  it.each(["legacy", "flight-plan"])("records signed evidence for %s writes", mode => {
    vi.stubEnv("CTC_FINDINGS_LOG", "on");
    vi.stubEnv("CTC_AUDIT_HMAC_KEY", "integration-test-key");
    const root = makeProject(); roots.push(root);
    const result = mode === "legacy"
      ? proposeWrite({ root, path: "src/ready.ts", content: cleanSource })
      : applyWrite(root, { path: "src/ready.ts", content: cleanSource, plan: plan() });
    expect(result.written).toBe(true);
    const record = readFindings(root).find(item => item.writeEvidence?.transactionId === result.evidence?.transactionId);
    expect(record?.writeEvidence).toEqual(result.evidence);
    expect(record?.planSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyChain(root).ok).toBe(true);
    expect(verifyChain(root, undefined, "wrong-key").ok).toBe(false);
  });
  it("does not attach landed evidence to a check or rejected write", () => {
    vi.stubEnv("CTC_FINDINGS_LOG", "on");
    const root = makeProject(); roots.push(root);
    expect(reviewWrite({ root, path: "src/ready.ts", content: cleanSource, source: "ctc_hook", land: false }).written).toBe(false);
    expect(proposeWrite({ root, path: ".git/config", content: cleanSource }).written).toBe(false);
    expect(readFindings(root).every(record => !record.writeEvidence)).toBe(true);
    expect(fs.existsSync(path.join(root, "src/ready.ts"))).toBe(false);
  });
});
