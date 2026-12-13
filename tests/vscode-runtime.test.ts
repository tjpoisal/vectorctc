import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";

function editor(trusted = true) {
  const commands = new Map<string, (...args: any[]) => any>();
  const events: Record<string, (...args: any[]) => any> = {};
  const collection = { set: vi.fn(), delete: vi.fn(), dispose: vi.fn() };
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  const spawn = vi.fn(() => child);
  const uri = { scheme: "file", fsPath: "/workspace/src/file.ts", toString: () => "file:///workspace/src/file.ts" };
  const document = { uri, version: 1, isClosed: false, getText: () => "export const ready = true;" };
  const workspace = { isTrusted: trusted, getWorkspaceFolder: () => ({ uri: { fsPath: "/workspace" } }), getConfiguration: vi.fn(() => ({ get: (key: string) => key === "command" ? ["local-ctc"] : false })) } as any;
  for (const name of ["onDidCloseTextDocument", "onDidSaveTextDocument", "onDidOpenTextDocument", "onDidChangeTextDocument"]) workspace[name] = (callback: (...args: any[]) => any) => { events[name] = callback; return { dispose() {} }; };
  class Diagnostic { constructor(public range: any, public message: string, public severity: number) {} }
  const vscode = { workspace, window: { activeTextEditor: { document }, showWarningMessage: vi.fn() }, Diagnostic, Range: class {}, DiagnosticSeverity: { Warning: 1 }, commands: { registerCommand: (name: string, callback: (...args: any[]) => any) => { commands.set(name, callback); return { dispose() {} }; } }, languages: { createDiagnosticCollection: () => collection, registerCodeActionsProvider: () => ({ dispose() {} }) } };
  const context = { subscriptions: [] as any[] };
  const mod = { exports: {} as any };
  vm.runInNewContext(fs.readFileSync(path.resolve("integrations/vscode/src/extension.js"), "utf8"), { module: mod, require: (name: string) => name === "vscode" ? vscode : name === "node:child_process" ? { spawn } : path, process, AbortController, setTimeout, clearTimeout });
  mod.exports.activate(context);
  return { commands, events, child, spawn, collection, document, context, workspace };
}

it("does not run workspace commands in an untrusted workspace", async () => {
  const host = editor(false);
  await host.commands.get("vectorctc.checkFile")!();
  expect(host.spawn).not.toHaveBeenCalled();
});
it("surfaces an unavailable CLI and scopes configuration to the document", async () => {
  const host = editor();
  const checking = host.commands.get("vectorctc.checkFile")!();
  host.child.emit("error", new Error("CLI unavailable"));
  await checking;
  expect(host.collection.set.mock.calls[0][1][0].code).toBe("CTC_UNAVAILABLE");
  expect(host.workspace.getConfiguration).toHaveBeenCalledWith("vectorctc", host.document.uri);
});
it("cancels pending work immediately when the document changes, even with check-on-type off", async () => {
  const host = editor();
  const checking = host.commands.get("vectorctc.checkFile")!();
  host.document.version += 1;
  host.events.onDidChangeTextDocument({ document: host.document });
  await checking;
  expect(host.child.kill).toHaveBeenCalled();
  expect(host.collection.set).not.toHaveBeenCalled();
});
it("cancels subprocesses on disposal without publishing late diagnostics", async () => {
  const host = editor();
  const checking = host.commands.get("vectorctc.checkFile")!();
  host.context.subscriptions[0].dispose();
  await checking;
  expect(host.child.kill).toHaveBeenCalled();
  expect(host.collection.set).not.toHaveBeenCalled();
  expect(host.collection.dispose).toHaveBeenCalled();
});
it("rejects a malformed CLI payload instead of treating it as a clean result", async () => {
  const host = editor();
  const checking = host.commands.get("vectorctc.checkFile")!();
  host.child.stdout.emit("data", JSON.stringify({ cleared: true, violations: "invalid" }));
  host.child.emit("close", 0);
  await checking;
  expect(host.collection.set.mock.calls[0][1][0].code).toBe("CTC_UNAVAILABLE");
});
