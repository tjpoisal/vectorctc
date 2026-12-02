import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { withOverlay, clearGateProjectsForTests } from "../src/gate/overlay.js";
it("rebuilds import references after a routed write changes a cached source file", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctc-refresh-"));
  try {
    const a = path.join(root, "a.ts");
    fs.writeFileSync(a, 'import { first } from "./b"; export const value = first;');
    fs.writeFileSync(path.join(root, "b.ts"), "export const first = 1; export const second = 2;");
    const check = (file: string, text: string) => withOverlay(root, file, text, (source, project) => {
      source.getPreEmitDiagnostics();
      return project.getSourceFiles().filter((f) => !f.isDeclarationFile()).flatMap((f) => f.getImportDeclarations().map((i) => i.getModuleSpecifierValue()));
    });
    expect(check("a.ts", 'import { second } from "./b"; export const value = second;')).toContain("./b");
    fs.writeFileSync(a, 'import { second } from "./b"; export const value = second;');
    const changed = new Date(Date.now() + 2000); fs.utimesSync(a, changed, changed);
    expect(check("new.ts", 'import { value } from "./a"; export const result = value;')).toContain("./a");
    expect(check("a.ts", "export const value = 3;")).not.toContain("./b");
  } finally { clearGateProjectsForTests(root); fs.rmSync(root, { recursive: true, force: true }); }
});
