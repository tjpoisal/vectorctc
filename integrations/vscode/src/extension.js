// Editor checks and fixes use the CLI's gate. Unavailable checks remain visible as warnings.
const vscode = require("vscode");
const { spawn } = require("node:child_process");
const path = require("node:path");
let mapModule;
async function map() { mapModule ??= await import("./map.mjs"); return mapModule; }

function parseResult(out, code) {
  if (code !== 0 && code !== 2) return null;
  try {
    const payload = JSON.parse(out);
    return payload && typeof payload.cleared === "boolean" && Array.isArray(payload.violations) && Array.isArray(payload.warnings ?? []) ? payload : null;
  } catch { return null; }
}

function collectCheck(child, text, signal) {
  return new Promise((resolve) => {
    let out = "", settled = false;
    const finish = (payload, kill = false) => {
      if (settled) return;
      settled = true; clearTimeout(timeout); signal?.removeEventListener("abort", abort);
      if (kill) {
        child.kill();
        const force = setTimeout(() => child.kill("SIGKILL"), 250); force.unref();
        child.once("exit", () => clearTimeout(force));
      }
      resolve(payload);
    };
    const abort = () => finish(null, true);
    const timeout = setTimeout(abort, 15000);
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", abort); child.stdin.on("error", abort);
    child.stdout.on("data", chunk => { out += chunk; if (out.length > 4 * 1024 * 1024) abort(); });
    child.stderr.resume();
    child.on("close", code => finish(parseResult(out, code)));
    if (signal?.aborted) abort();
    else child.stdin.end(text);
  });
}

function runCheck(root, relative, text, command, signal) {
  if (!Array.isArray(command) || !command.length || !command.every(part => typeof part === "string") || !command[0] || signal?.aborted) return Promise.resolve(null);
  try {
    const [bin, ...args] = command;
    const child = spawn(bin, [...args, "check", relative, "--content-from", "stdin", "--json"], { cwd: root, env: { ...process.env, CTC_ROOT: root, CTC_FINDINGS_LOG: "off" } });
    return collectCheck(child, text, signal);
  } catch { return Promise.resolve(null); }
}

function diagnostic(item) {
  const severities = { error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning, information: vscode.DiagnosticSeverity.Information };
  const result = new vscode.Diagnostic(new vscode.Range(item.range.startLine, item.range.startCol, item.range.endLine, item.range.endCol), item.message, severities[item.severity]);
  result.code = item.code; result.source = item.source; return result;
}

class Checks {
  fixes = new Map(); timers = new Map(); requests = new Map(); disposed = false;
  constructor(collection) { this.collection = collection; }
  config(uri) { return vscode.workspace.getConfiguration("vectorctc", uri); }
  cancel(key) {
    clearTimeout(this.timers.get(key)); this.timers.delete(key);
    this.requests.get(key)?.abort(); this.requests.delete(key);
  }
  async review(document, text) {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (this.disposed || !vscode.workspace.isTrusted || !folder || document.uri.scheme !== "file") return null;
    const key = document.uri.toString(); this.cancel(key);
    const controller = new AbortController(); this.requests.set(key, controller);
    const version = document.version;
    const relative = path.relative(folder.uri.fsPath, document.uri.fsPath).split(path.sep).join("/");
    const payload = await runCheck(folder.uri.fsPath, relative, text, this.config(document.uri).get("command"), controller.signal);
    if (this.disposed || controller.signal.aborted || document.isClosed || document.version !== version || !vscode.workspace.isTrusted) return null;
    this.requests.delete(key); return { payload, version };
  }
  async check(document) {
    const reviewed = await this.review(document, document.getText());
    if (!reviewed) return;
    const key = document.uri.toString();
    if (!reviewed.payload) {
      this.fixes.delete(key);
      const warning = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), "VectorCTC could not check this buffer. Verify the configured local CLI and retry; this buffer has not been cleared.", vscode.DiagnosticSeverity.Warning);
      warning.source = "VectorCTC"; warning.code = "CTC_UNAVAILABLE";
      this.collection.set(document.uri, [warning]); return;
    }
    const { toDiagnostics } = await map();
    if (!currentReview(this, document, reviewed)) return;
    const items = toDiagnostics(reviewed.payload);
    this.fixes.set(key, { version: reviewed.version, items });
    this.collection.set(document.uri, items.map(diagnostic));
  }
  schedule(document) {
    const key = document.uri.toString(); this.cancel(key); this.fixes.delete(key);
    if (this.config(document.uri).get("checkOnType")) this.timers.set(key, setTimeout(() => this.check(document), this.config(document.uri).get("debounceMs")));
  }
  close(document) {
    const key = document.uri.toString(); this.cancel(key); this.fixes.delete(key); this.collection.delete(document.uri);
  }
  dispose() {
    this.disposed = true;
    for (const key of new Set([...this.timers.keys(), ...this.requests.keys()])) this.cancel(key);
    this.fixes.clear(); this.collection.dispose();
  }
}

function currentReview(checks, document, reviewed) {
  return !checks.disposed && vscode.workspace.isTrusted && !document.isClosed && document.version === reviewed.version;
}

function warn(message) { void vscode.window.showWarningMessage(`VectorCTC: ${message}`); }
async function applyFix(checks, uri, hunks) {
  if (!vscode.workspace.isTrusted) return;
  const document = await vscode.workspace.openTextDocument(uri);
  const version = document.version;
  const { applyHunks } = await map();
  if (document.isClosed || document.version !== version) return warn("buffer changed; re-check the file.");
  const next = applyHunks(document.getText(), hunks);
  if (next === null) return warn("the fix no longer applies; re-check the file.");
  const reviewed = await checks.review(document, next);
  if (!reviewed?.payload || reviewed.payload.cleared !== true || !currentReview(checks, document, reviewed)) return warn("fix not cleared or buffer changed; re-check before applying.");
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), next);
  await vscode.workspace.applyEdit(edit); await checks.check(document);
}

function codeActions(checks, document, range) {
  const cached = checks.fixes.get(document.uri.toString());
  if (!vscode.workspace.isTrusted || cached?.version !== document.version) return [];
  return cached.items.filter(item => item.fix && item.range.startLine <= range.end.line && item.range.endLine >= range.start.line).map(item => {
    const action = new vscode.CodeAction(item.fix.title, vscode.CodeActionKind.QuickFix);
    action.command = { command: "vectorctc.applyFix", title: item.fix.title, arguments: [document.uri, item.fix.hunks] }; return action;
  });
}

function activate(context) {
  const checks = new Checks(vscode.languages.createDiagnosticCollection("vectorctc"));
  context.subscriptions.push(checks,
    vscode.workspace.onDidCloseTextDocument(document => checks.close(document)),
    vscode.workspace.onDidSaveTextDocument(document => checks.check(document)),
    vscode.workspace.onDidOpenTextDocument(document => checks.check(document)),
    vscode.workspace.onDidChangeTextDocument(event => checks.schedule(event.document)),
    vscode.commands.registerCommand("vectorctc.checkFile", () => vscode.window.activeTextEditor && checks.check(vscode.window.activeTextEditor.document)),
    vscode.commands.registerCommand("vectorctc.applyFix", (uri, hunks) => applyFix(checks, uri, hunks)),
    vscode.languages.registerCodeActionsProvider({ scheme: "file" }, { provideCodeActions: (document, range) => codeActions(checks, document, range) }),
  );
}
module.exports = { activate, deactivate() {} };
