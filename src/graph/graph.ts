import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";

import { ts } from "ts-morph";

import { outline } from "../lang/outline.js";
import { toPosix } from "../paths.js";

/**
 * VectorCTC graph (3.5): a deterministic, local knowledge graph of the
 * project — files, symbols, packages, docs and configs as nodes; imports,
 * calls, references, heritage and containment as edges. Parsed with the
 * TypeScript compiler AST (TS/JS) and the existing tree-sitter outlines
 * (Python/Go, with their regex fallbacks). No LLM, no network.
 *
 * Every edge carries provenance: EXTRACTED when the connection is stated
 * verbatim in the source (a package name in an import, a `contains`
 * relation), INFERRED when VectorCTC resolved it (which file an import
 * lands on, which symbol a call targets).
 */

export const GRAPH_SCHEMA_VERSION = 1;
export const GRAPH_PROTOCOL = "ctc.graph.v1";
export const GRAPH_DIR = path.join(".ctc", "graph");

export type NodeKind = "file" | "symbol" | "package" | "doc" | "config";
export type EdgeKind = "contains" | "imports" | "calls" | "references" | "extends" | "implements" | "depends-on";
export type Provenance = "EXTRACTED" | "INFERRED";

export interface GraphNode {
  id: string;
  kind: NodeKind;
  name: string;
  label: string;
  path?: string;
  line?: number;
  exported?: boolean;
  language?: string;
  test?: boolean;
  repo?: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  provenance: Provenance;
  line?: number;
}

export interface CodeGraph {
  protocol: typeof GRAPH_PROTOCOL;
  schemaVersion: number;
  generatedAt: string;
  rootName: string;
  repos: string[];
  repoRoots?: string[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: { files: number; symbols: number; packages: number; docs: number; configs: number; edges: number; extracted: number; inferred: number };
}

export class GraphResolveError extends Error {
  readonly candidates: string[];
  constructor(message: string, candidates: string[] = []) {
    super(message);
    this.name = "GraphResolveError";
    this.candidates = candidates;
  }
}

const IGNORE_DIRS = new Set([
  "node_modules", "dist", "build", "coverage", ".git", ".ctc", ".next", "out", ".turbo",
  ".venv", "venv", "__pycache__", "vendor", "target", ".cache", "tmp",
]);
const CODE_EXT = new Map([
  [".ts", "typescript"], [".tsx", "typescript"], [".mts", "typescript"], [".cts", "typescript"],
  [".js", "javascript"], [".jsx", "javascript"], [".mjs", "javascript"], [".cjs", "javascript"],
  [".py", "python"], [".go", "go"],
]);
const DOC_EXT = new Set([".md", ".mdx", ".rst", ".txt"]);
const CONFIG_NAMES = new Set([
  "package.json", "tsconfig.json", "ctc.config.json", "go.mod", "pyproject.toml", "Cargo.toml",
  "docker-compose.yml", "docker-compose.yaml", "Dockerfile", ".pre-commit-hooks.yaml",
]);
const CONFIG_EXT = new Set([".json", ".yml", ".yaml", ".toml"]);
const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
const MAX_FILE_BYTES = 2_000_000;

interface ImportRef { specifier: string; names: Array<{ imported: string; local: string }>; line: number }
interface SymbolRef { name: string; qualified: string; kind: string; line: number; exported: boolean }
interface CallRef { caller: string | null; callee: string; receiver?: string; line: number }
interface HeritageRef { symbol: string; target: string; kind: "extends" | "implements"; line: number }
interface Extraction {
  language: string | null;
  symbols: SymbolRef[];
  imports: ImportRef[];
  calls: CallRef[];
  heritage: HeritageRef[];
  references: Array<{ name: string; line: number }>;
  packages: string[];
  docLinks: string[];
}

const emptyExtraction = (): Extraction => ({
  language: null, symbols: [], imports: [], calls: [], heritage: [], references: [], packages: [], docLinks: [],
});

function packageNameOf(specifier: string): string {
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return scope && name ? `${scope}/${name}` : specifier;
  }
  return specifier.split("/")[0] ?? specifier;
}

function isTestPath(rel: string): boolean {
  return /(^|\/)(tests?|__tests__|spec)(\/|$)/.test(rel) || /\.(test|spec)\.[tj]sx?$/.test(rel) || /_test\.go$/.test(rel) || /(^|\/)test_[^/]+\.py$/.test(rel);
}

// ---------------------------------------------------------------- extraction

function extractTsJs(rel: string, text: string, language: string): Extraction {
  const out = emptyExtraction();
  out.language = language;
  const kind = rel.endsWith(".tsx") ? ts.ScriptKind.TSX : rel.endsWith(".jsx") ? ts.ScriptKind.JSX
    : language === "javascript" ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
  const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const hasExport = (node: ts.Node): boolean =>
    Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
  const exportedNames = new Set<string>();

  const visit = (node: ts.Node, owner: string | null): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const names: ImportRef["names"] = [];
      const clause = node.importClause;
      if (clause?.name) names.push({ imported: "default", local: clause.name.text });
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) names.push({ imported: (el.propertyName ?? el.name).text, local: el.name.text });
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        names.push({ imported: "*", local: bindings.name.text });
      }
      out.imports.push({ specifier: node.moduleSpecifier.text, names, line: lineOf(node) });
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const names: ImportRef["names"] = [];
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const el of node.exportClause.elements) names.push({ imported: (el.propertyName ?? el.name).text, local: el.name.text });
        }
        out.imports.push({ specifier: node.moduleSpecifier.text, names, line: lineOf(node) });
      } else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) exportedNames.add((el.propertyName ?? el.name).text);
      }
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      out.symbols.push({ name: node.name.text, qualified: owner ? `${owner}.${node.name.text}` : node.name.text, kind: "function", line: lineOf(node), exported: hasExport(node) });
      owner = node.name.text;
    } else if (ts.isClassDeclaration(node) && node.name) {
      out.symbols.push({ name: node.name.text, qualified: node.name.text, kind: "class", line: lineOf(node), exported: hasExport(node) });
      for (const heritage of node.heritageClauses ?? []) {
        for (const type of heritage.types) {
          out.heritage.push({
            symbol: node.name.text,
            target: type.expression.getText(sf).split(".").pop() ?? "",
            kind: heritage.token === ts.SyntaxKind.ExtendsKeyword ? "extends" : "implements",
            line: lineOf(node),
          });
        }
      }
      owner = node.name.text;
    } else if (ts.isInterfaceDeclaration(node)) {
      out.symbols.push({ name: node.name.text, qualified: node.name.text, kind: "interface", line: lineOf(node), exported: hasExport(node) });
      for (const heritage of node.heritageClauses ?? []) {
        for (const type of heritage.types) {
          out.heritage.push({ symbol: node.name.text, target: type.expression.getText(sf).split(".").pop() ?? "", kind: "extends", line: lineOf(node) });
        }
      }
    } else if (ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
      out.symbols.push({ name: node.name.text, qualified: node.name.text, kind: ts.isEnumDeclaration(node) ? "enum" : "type", line: lineOf(node), exported: hasExport(node) });
    } else if (ts.isMethodDeclaration(node) && node.name && owner) {
      const name = node.name.getText(sf);
      out.symbols.push({ name, qualified: `${owner}.${name}`, kind: "method", line: lineOf(node), exported: false });
      owner = `${owner}.${name}`;
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const stmt = node.parent?.parent;
      const topLevel = stmt !== undefined && ts.isVariableStatement(stmt) && ts.isSourceFile(stmt.parent);
      if (topLevel) {
        const init = node.initializer;
        const fnLike = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
        out.symbols.push({ name: node.name.text, qualified: node.name.text, kind: fnLike ? "function" : "const", line: lineOf(node), exported: stmt ? hasExport(stmt) : false });
        if (fnLike) owner = node.name.text;
      }
    } else if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (ts.isIdentifier(expr)) {
        const callee = expr.text;
        if (/^[A-Za-z_$][\w$]*$/.test(callee)) out.calls.push({ caller: owner, callee, line: lineOf(node) });
      } else if (ts.isPropertyAccessExpression(expr)) {
        const callee = expr.name.text;
        const receiver = expr.expression.kind === ts.SyntaxKind.ThisKeyword ? "this"
          : ts.isIdentifier(expr.expression) ? expr.expression.text
          : undefined;
        if (/^[A-Za-z_$][\w$]*$/.test(callee)) {
          out.calls.push({ caller: owner, callee, ...(receiver ? { receiver } : {}), line: lineOf(node) });
        }
      }
      if (ts.isIdentifier(expr) && expr.text === "require" && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        out.imports.push({ specifier: node.arguments[0].text, names: [], line: lineOf(node) });
      }
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      out.references.push({ name: node.expression.text, line: lineOf(node) });
    }
    node.forEachChild((child) => visit(child, owner));
  };
  visit(sf, null);
  for (const symbol of out.symbols) if (exportedNames.has(symbol.name)) symbol.exported = true;
  return out;
}

function extractOutline(language: "python" | "go", text: string): Extraction {
  const out = emptyExtraction();
  out.language = language;
  const result = outline(language, text);
  for (const fn of result.functions) {
    out.symbols.push({ name: fn.name, qualified: fn.qualified, kind: fn.qualified.includes(".") ? "method" : "function", line: fn.start, exported: !fn.name.startsWith("_") });
    for (const callee of fn.calls) out.calls.push({ caller: fn.qualified, callee, line: fn.start });
  }
  for (const name of result.topLevel) {
    if (!out.symbols.some((s) => s.qualified === name)) {
      out.symbols.push({ name, qualified: name, kind: "symbol", line: 1, exported: !name.startsWith("_") });
    }
  }
  for (const imp of result.imports) {
    const specifier = imp.dots > 0 ? `${".".repeat(imp.dots)}${imp.module}` : imp.module;
    out.imports.push({
      specifier,
      names: imp.names.filter((n) => n !== "*").map((n) => ({ imported: n.split(".").pop() ?? n, local: n.split(".").pop() ?? n })),
      line: imp.line,
    });
  }
  for (const attr of result.attributes) out.references.push({ name: attr.attribute, line: attr.line });
  return out;
}

function extractFile(rel: string, text: string): Extraction {
  const ext = path.posix.extname(rel).toLowerCase();
  const base = path.posix.basename(rel);
  const language = CODE_EXT.get(ext);
  if (language === "typescript" || language === "javascript") return extractTsJs(rel, text, language);
  if (language === "python" || language === "go") return extractOutline(language, text);
  const out = emptyExtraction();
  if (DOC_EXT.has(ext)) {
    out.language = "markdown";
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const target = match[1] ?? "";
      if (!/^(https?:|mailto:|#)/.test(target)) out.docLinks.push(target.split("#")[0] ?? target);
    }
    for (const match of text.matchAll(/^#{1,3}\s+(.+)$/gm)) {
      const name = (match[1] ?? "").trim();
      if (name) out.symbols.push({ name, qualified: name, kind: "heading", line: 1, exported: false });
    }
  }
  if (base === "package.json") {
    try {
      const pkg = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
      for (const group of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
        for (const name of Object.keys(pkg[group] ?? {})) out.packages.push(name);
      }
    } catch { /* malformed package.json still gets a config node */ }
  }
  if (base === "go.mod") {
    for (const match of text.matchAll(/^\s*(?:require\s+)?([\w./-]+\.[\w./-]+)\s+v[\d.]/gm)) out.packages.push(match[1] ?? "");
  }
  return out;
}

function nodeKindFor(rel: string): NodeKind {
  const ext = path.posix.extname(rel).toLowerCase();
  const base = path.posix.basename(rel);
  if (CODE_EXT.has(ext)) return "file";
  if (DOC_EXT.has(ext)) return "doc";
  if (CONFIG_NAMES.has(base) || CONFIG_EXT.has(ext)) return "config";
  return "file";
}

function isGraphFile(rel: string): boolean {
  const ext = path.posix.extname(rel).toLowerCase();
  const base = path.posix.basename(rel);
  return CODE_EXT.has(ext) || DOC_EXT.has(ext) || CONFIG_NAMES.has(base) || CONFIG_EXT.has(ext);
}

function walkFiles(root: string, dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      walkFiles(root, path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      const rel = toPosix(path.relative(root, path.join(dir, entry.name)));
      if (isGraphFile(rel)) out.push(rel);
    }
  }
}

// ---------------------------------------------------------------- build

export interface BuildOptions {
  /** Extra repo roots to aggregate (Team). The first root is `root`. */
  repos?: string[];
  /** Write graph.json/graph.html/GRAPH_REPORT.md + cache under .ctc/graph. Default true. */
  write?: boolean;
  now?: Date;
}

export interface BuildResult {
  graph: CodeGraph;
  outDir: string;
  parsed: number;
  cached: number;
}

interface CacheFile { schemaVersion: number; files: Record<string, { hash: string; extraction: Extraction }> }

function readCache(outDir: string): CacheFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(outDir, "cache.json"), "utf8")) as CacheFile;
    if (parsed.schemaVersion === GRAPH_SCHEMA_VERSION && parsed.files) return parsed;
  } catch { /* cold cache */ }
  return { schemaVersion: GRAPH_SCHEMA_VERSION, files: {} };
}

function resolveImportFile(fromRel: string, specifier: string, fileSet: Set<string>): string | null {
  if (!specifier.startsWith(".")) return null;
  let normalized = specifier;
  if (fromRel.endsWith(".py")) {
    const match = specifier.match(/^(\.+)(.*)$/);
    if (match) {
      const dots = (match[1] ?? ".").length;
      const rest = (match[2] ?? "").replace(/\./g, "/");
      const relPrefix = dots === 1 ? "./" : "../".repeat(dots - 1);
      normalized = `${relPrefix}${rest}`;
    }
  }
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), normalized));
  const candidates = [
    base,
    ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".py", ".go", ".json", ".md"].map((ext) => `${base}${ext}`),
    ...["index.ts", "index.tsx", "index.js", "index.jsx", "__init__.py"].map((name) => `${base}/${name}`),
    base.replace(/\.js$/, ".ts"), base.replace(/\.mjs$/, ".mts"), base.replace(/\.cjs$/, ".cts"),
  ];
  for (const candidate of candidates) if (fileSet.has(candidate)) return candidate;
  return null;
}

function repoLabelsFor(roots: string[]): string[] {
  const counts = new Map<string, number>();
  for (const r of roots) {
    const base = path.basename(r);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return roots.map((r) => {
    const base = path.basename(r);
    if ((counts.get(base) ?? 0) === 1) return base;
    const parent = path.basename(path.dirname(r));
    const candidate = parent ? `${parent}/${base}` : base;
    const n = (seen.get(candidate) ?? 0) + 1;
    seen.set(candidate, n);
    return n === 1 ? candidate : `${candidate}-${n}`;
  });
}

export function buildGraph(root: string, options: BuildOptions = {}): BuildResult {
  const roots = [root, ...(options.repos ?? [])].map((item) => path.resolve(item));
  const repoLabels = repoLabelsFor(roots);
  const multi = roots.length > 1;
  const outDir = path.join(roots[0] as string, GRAPH_DIR);
  const cache = readCache(outDir);
  const nextCache: CacheFile = { schemaVersion: GRAPH_SCHEMA_VERSION, files: {} };
  let parsed = 0;
  let cached = 0;

  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const addNode = (node: GraphNode): void => { if (!nodes.has(node.id)) nodes.set(node.id, node); };
  const addEdge = (edge: GraphEdge): void => {
    const key = `${edge.from}\0${edge.to}\0${edge.kind}`;
    if (edge.from === edge.to || edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(edge);
  };

  const repoPackageNames = new Map<string, string>(); // package name -> repo label

  for (let repoIndex = 0; repoIndex < roots.length; repoIndex += 1) {
    const repoRoot = roots[repoIndex] as string;
    const repoLabel = repoLabels[repoIndex] as string;
    const prefix = multi ? `${repoLabel}:` : "";
    const files: string[] = [];
    walkFiles(repoRoot, repoRoot, files);
    files.sort();
    const fileSet = new Set(files);

    const extractions = new Map<string, Extraction>();
    for (const rel of files) {
      const absolute = path.join(repoRoot, rel);
      let text: string;
      try {
        if (fs.statSync(absolute).size > MAX_FILE_BYTES) { extractions.set(rel, emptyExtraction()); continue; }
        text = fs.readFileSync(absolute, "utf8");
      } catch {
        continue;
      }
      const hash = crypto.createHash("sha256").update(text).digest("hex");
      const cacheKey = `${prefix}${rel}`;
      const hit = cache.files[cacheKey];
      if (hit && hit.hash === hash) {
        extractions.set(rel, hit.extraction);
        nextCache.files[cacheKey] = hit;
        cached += 1;
      } else {
        const extraction = extractFile(rel, text);
        extractions.set(rel, extraction);
        nextCache.files[cacheKey] = { hash, extraction };
        parsed += 1;
      }
    }

    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as { name?: string };
      if (pkg.name) repoPackageNames.set(pkg.name, repoLabel);
    } catch { /* not an npm package */ }

    const fileId = (rel: string): string => `${prefix}file:${rel}`;
    const symbolId = (rel: string, qualified: string): string => `${prefix}symbol:${rel}#${qualified}`;
    const packageId = (name: string): string => `package:${name}`;

    // symbol name -> ids, for call/reference resolution
    const symbolsByName = new Map<string, string[]>();
    for (const rel of files) {
      const extraction = extractions.get(rel) ?? emptyExtraction();
      const kind = nodeKindFor(rel);
      addNode({
        id: fileId(rel), kind, name: path.posix.basename(rel), label: rel, path: rel,
        ...(extraction.language ? { language: extraction.language } : {}),
        ...(isTestPath(rel) ? { test: true } : {}),
        ...(multi ? { repo: repoLabel } : {}),
      });
      for (const symbol of extraction.symbols) {
        const id = symbolId(rel, symbol.qualified);
        addNode({
          id, kind: "symbol", name: symbol.name, label: `${symbol.qualified} (${rel})`, path: rel,
          line: symbol.line, exported: symbol.exported,
          ...(multi ? { repo: repoLabel } : {}),
        });
        addEdge({ from: fileId(rel), to: id, kind: "contains", provenance: "EXTRACTED", line: symbol.line });
        const list = symbolsByName.get(symbol.name) ?? [];
        list.push(id);
        symbolsByName.set(symbol.name, list);
      }
      for (const name of extraction.packages) {
        addNode({ id: packageId(name), kind: "package", name, label: name });
        addEdge({ from: fileId(rel), to: packageId(name), kind: "depends-on", provenance: "EXTRACTED" });
      }
    }

    for (const rel of files) {
      const extraction = extractions.get(rel) ?? emptyExtraction();
      const localBindings = new Map<string, string>(); // local name -> symbol id
      for (const imp of extraction.imports) {
        const targetFile = resolveImportFile(rel, imp.specifier, fileSet);
        if (targetFile) {
          addEdge({ from: fileId(rel), to: fileId(targetFile), kind: "imports", provenance: "INFERRED", line: imp.line });
          for (const name of imp.names) {
            if (name.imported === "*" || name.imported === "default") continue;
            const targetExtraction = extractions.get(targetFile);
            const match = targetExtraction?.symbols.find((s) => s.name === name.imported && !s.qualified.includes("."));
            if (match) localBindings.set(name.local, symbolId(targetFile, match.qualified));
          }
        } else if (!imp.specifier.startsWith(".") && !BUILTINS.has(imp.specifier)) {
          const name = packageNameOf(imp.specifier);
          addNode({ id: packageId(name), kind: "package", name, label: name });
          addEdge({ from: fileId(rel), to: packageId(name), kind: "imports", provenance: "EXTRACTED", line: imp.line });
        }
      }
      for (const link of extraction.docLinks) {
        const target = resolveImportFile(rel, link.startsWith(".") ? link : `./${link}`, fileSet);
        if (target) addEdge({ from: fileId(rel), to: fileId(target), kind: "references", provenance: "EXTRACTED" });
      }
      const resolveName = (name: string): string | null => {
        const bound = localBindings.get(name);
        if (bound) return bound;
        const ownTop = extraction.symbols.find((s) => s.name === name && !s.qualified.includes("."));
        if (ownTop) return symbolId(rel, ownTop.qualified);
        const ownMatches = extraction.symbols.filter((s) => s.name === name);
        if (ownMatches.length === 1) return symbolId(rel, (ownMatches[0] as SymbolRef).qualified);
        if (ownMatches.length > 1) return null;
        const global = symbolsByName.get(name) ?? [];
        return global.length === 1 ? (global[0] as string) : null;
      };
      const resolveCall = (call: CallRef): string | null => {
        if (call.receiver === "this" || call.receiver === "self") {
          const ownerType = call.caller?.includes(".") ? call.caller.split(".")[0] : null;
          if (!ownerType) return null;
          const member = extraction.symbols.find((s) => s.qualified === `${ownerType}.${call.callee}`);
          return member ? symbolId(rel, member.qualified) : null;
        }
        if (call.receiver) {
          const direct = extraction.symbols.find((s) => s.qualified === `${call.receiver}.${call.callee}`);
          if (direct) return symbolId(rel, direct.qualified);
          return resolveName(call.callee);
        }
        return resolveName(call.callee);
      };
      for (const call of extraction.calls) {
        const target = resolveCall(call);
        if (!target) continue;
        const callerSymbol = call.caller ? extraction.symbols.find((s) => s.qualified === call.caller) : undefined;
        const from = callerSymbol ? symbolId(rel, callerSymbol.qualified) : fileId(rel);
        addEdge({ from, to: target, kind: "calls", provenance: "INFERRED", line: call.line });
      }
      for (const ref of extraction.references) {
        const target = resolveName(ref.name);
        if (target) addEdge({ from: fileId(rel), to: target, kind: "references", provenance: "INFERRED", line: ref.line });
      }
      for (const heritage of extraction.heritage) {
        const target = resolveName(heritage.target);
        const own = extraction.symbols.find((s) => s.name === heritage.symbol);
        if (target && own) {
          addEdge({ from: symbolId(rel, own.qualified), to: target, kind: heritage.kind, provenance: "INFERRED", line: heritage.line });
        }
      }
    }
  }

  // Cross-repo: a package node that is another aggregated repo becomes an edge into that repo.
  if (multi) {
    for (const edge of [...edges]) {
      if (!edge.to.startsWith("package:")) continue;
      const repoLabel = repoPackageNames.get(edge.to.slice("package:".length));
      if (!repoLabel || edge.from.startsWith(`${repoLabel}:`)) continue;
      const target = [...nodes.values()].find((n) => n.repo === repoLabel && n.path === "package.json")
        ?? [...nodes.values()].find((n) => n.repo === repoLabel && n.kind === "file");
      if (target) addEdge({ from: edge.from, to: target.id, kind: "depends-on", provenance: "INFERRED" });
    }
  }

  const nodeList = [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id));
  edges.sort((a, b) => `${a.from}\0${a.to}\0${a.kind}`.localeCompare(`${b.from}\0${b.to}\0${b.kind}`));
  const count = (kind: NodeKind): number => nodeList.filter((n) => n.kind === kind).length;
  const graph: CodeGraph = {
    protocol: GRAPH_PROTOCOL,
    schemaVersion: GRAPH_SCHEMA_VERSION,
    generatedAt: (options.now ?? new Date()).toISOString(),
    rootName: repoLabels[0] ?? path.basename(roots[0] as string),
    repos: repoLabels,
    repoRoots: roots,
    nodes: nodeList,
    edges,
    stats: {
      files: count("file"), symbols: count("symbol"), packages: count("package"),
      docs: count("doc"), configs: count("config"), edges: edges.length,
      extracted: edges.filter((e) => e.provenance === "EXTRACTED").length,
      inferred: edges.filter((e) => e.provenance === "INFERRED").length,
    },
  };

  if (options.write !== false) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "graph.json"), `${JSON.stringify(graph, null, 2)}\n`, "utf8");
    fs.writeFileSync(path.join(outDir, "graph.html"), renderGraphHtml(graph), "utf8");
    fs.writeFileSync(path.join(outDir, "GRAPH_REPORT.md"), renderGraphReport(graph), "utf8");
    fs.writeFileSync(path.join(outDir, "cache.json"), `${JSON.stringify(nextCache)}\n`, "utf8");
  }
  return { graph, outDir, parsed, cached };
}

export function loadGraph(root: string): CodeGraph | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(path.resolve(root), GRAPH_DIR, "graph.json"), "utf8")) as CodeGraph;
    return parsed.protocol === GRAPH_PROTOCOL ? parsed : null;
  } catch {
    return null;
  }
}

/** Load the stored graph, building (and writing) it first when missing. */
export function ensureGraph(root: string): CodeGraph {
  return loadGraph(root) ?? buildGraph(root).graph;
}

// ---------------------------------------------------------------- queries

function adjacency(graph: CodeGraph): { out: Map<string, GraphEdge[]>; into: Map<string, GraphEdge[]>; byId: Map<string, GraphNode> } {
  const out = new Map<string, GraphEdge[]>();
  const into = new Map<string, GraphEdge[]>();
  for (const edge of graph.edges) {
    let outList = out.get(edge.from);
    if (!outList) { outList = []; out.set(edge.from, outList); }
    outList.push(edge);
    let intoList = into.get(edge.to);
    if (!intoList) { intoList = []; into.set(edge.to, intoList); }
    intoList.push(edge);
  }
  return { out, into, byId: new Map(graph.nodes.map((n) => [n.id, n])) };
}

/** Resolve a user term to exactly one node. Ambiguity refuses with candidates — never guesses. */
export function resolveNode(graph: CodeGraph, term: string): GraphNode {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const exact = byId.get(term);
  if (exact) return exact;
  const byPath = graph.nodes.filter((n) => n.path === term && n.kind !== "symbol");
  if (byPath.length === 1) return byPath[0] as GraphNode;
  if (byPath.length > 1) {
    throw new GraphResolveError(`"${term}" matches ${byPath.length} nodes. Be specific:`, byPath.map((n) => n.id));
  }
  const qualified = graph.nodes.filter((n) => n.kind === "symbol" && n.id.endsWith(`#${term}`));
  if (qualified.length === 1) return qualified[0] as GraphNode;
  const byName = graph.nodes.filter((n) => n.name === term);
  if (byName.length === 1) return byName[0] as GraphNode;
  if (byName.length > 1) {
    throw new GraphResolveError(
      `"${term}" is ambiguous — ${byName.length} nodes share that name. Use a qualified id:`,
      byName.map((n) => n.id),
    );
  }
  const partial = graph.nodes.filter((n) => n.label.toLowerCase().includes(term.toLowerCase())).slice(0, 10);
  throw new GraphResolveError(`No node matches "${term}".`, partial.map((n) => n.id));
}

export interface QueryResult {
  protocol: typeof GRAPH_PROTOCOL;
  query: string;
  matches: Array<{ node: GraphNode; score: number; neighbors: Array<{ edge: GraphEdge; node: GraphNode | null }> }>;
}

export function queryGraph(graph: CodeGraph, question: string, limit = 10): QueryResult {
  const { out, into, byId } = adjacency(graph);
  const terms = question.toLowerCase().split(/[^a-z0-9_./-]+/).filter((t) => t.length > 1);
  const scored = graph.nodes.map((node) => {
    const hay = `${node.name} ${node.label} ${node.path ?? ""}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (node.name.toLowerCase() === term) score += 10;
      else if (node.name.toLowerCase().startsWith(term)) score += 5;
      else if (hay.includes(term)) score += 2;
    }
    if (score > 0 && node.kind === "symbol" && node.exported) score += 1;
    return { node, score };
  }).filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id))
    .slice(0, limit);
  return {
    protocol: GRAPH_PROTOCOL,
    query: question,
    matches: scored.map(({ node, score }) => ({
      node,
      score,
      neighbors: [...(out.get(node.id) ?? []), ...(into.get(node.id) ?? [])]
        .slice(0, 12)
        .map((edge) => ({ edge, node: byId.get(edge.from === node.id ? edge.to : edge.from) ?? null })),
    })),
  };
}

export interface PathResult {
  protocol: typeof GRAPH_PROTOCOL;
  from: GraphNode;
  to: GraphNode;
  found: boolean;
  hops: Array<{ node: GraphNode; via: GraphEdge | null }>;
}

export function graphPath(graph: CodeGraph, fromTerm: string, toTerm: string): PathResult {
  const from = resolveNode(graph, fromTerm);
  const to = resolveNode(graph, toTerm);
  const { out, into, byId } = adjacency(graph);
  const prev = new Map<string, { node: string; edge: GraphEdge }>();
  const queue = [from.id];
  const seen = new Set([from.id]);
  while (queue.length > 0) {
    const current = queue.shift() as string;
    if (current === to.id) break;
    const next: Array<{ id: string; edge: GraphEdge }> = [
      ...(out.get(current) ?? []).map((edge) => ({ id: edge.to, edge })),
      ...(into.get(current) ?? []).map((edge) => ({ id: edge.from, edge })),
    ];
    for (const item of next) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      prev.set(item.id, { node: current, edge: item.edge });
      queue.push(item.id);
    }
  }
  if (!seen.has(to.id)) return { protocol: GRAPH_PROTOCOL, from, to, found: false, hops: [] };
  const hops: PathResult["hops"] = [];
  let cursor: string | undefined = to.id;
  while (cursor) {
    const step = prev.get(cursor);
    hops.unshift({ node: byId.get(cursor) as GraphNode, via: step?.edge ?? null });
    cursor = step?.node;
  }
  return { protocol: GRAPH_PROTOCOL, from, to, found: true, hops };
}

export interface ExplainResult {
  protocol: typeof GRAPH_PROTOCOL;
  node: GraphNode;
  outgoing: Array<{ edge: GraphEdge; node: GraphNode | null }>;
  incoming: Array<{ edge: GraphEdge; node: GraphNode | null }>;
  summary: string;
}

export function explainNode(graph: CodeGraph, term: string): ExplainResult {
  const node = resolveNode(graph, term);
  const { out, into, byId } = adjacency(graph);
  const outgoing = (out.get(node.id) ?? []).map((edge) => ({ edge, node: byId.get(edge.to) ?? null }));
  const incoming = (into.get(node.id) ?? []).map((edge) => ({ edge, node: byId.get(edge.from) ?? null }));
  const kinds = [...new Set(outgoing.map((item) => item.edge.kind))].join(", ") || "nothing";
  return {
    protocol: GRAPH_PROTOCOL,
    node,
    outgoing,
    incoming,
    summary: `${node.label} (${node.kind}) — ${outgoing.length} outgoing (${kinds}), ${incoming.length} incoming.`,
  };
}

export interface BlastRadius {
  protocol: typeof GRAPH_PROTOCOL;
  target: GraphNode;
  dependents: Array<{ node: GraphNode; depth: number; via: EdgeKind }>;
  files: string[];
  tests: string[];
  summary: string;
}

const BLAST_KINDS = new Set<EdgeKind>(["imports", "calls", "references", "extends", "implements", "depends-on"]);

/** What breaks if this changes: everything that transitively depends on the target. */
export function blastRadius(graph: CodeGraph, term: string, maxDepth = 6): BlastRadius {
  const target = resolveNode(graph, term);
  const { into, byId } = adjacency(graph);
  const seeds = new Set<string>([target.id]);
  if (target.kind !== "symbol") {
    for (const node of graph.nodes) {
      if (node.kind === "symbol" && node.path === target.path && node.repo === target.repo) seeds.add(node.id);
    }
  }
  const depthOf = new Map<string, { depth: number; via: EdgeKind }>();
  let frontier = [...seeds];
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const edge of into.get(id) ?? []) {
        if (!BLAST_KINDS.has(edge.kind) || seeds.has(edge.from) || depthOf.has(edge.from)) continue;
        depthOf.set(edge.from, { depth, via: edge.kind });
        next.push(edge.from);
      }
    }
    frontier = next;
  }
  const dependents = [...depthOf.entries()]
    .map(([id, info]) => ({ node: byId.get(id) as GraphNode, depth: info.depth, via: info.via }))
    .filter((item) => item.node)
    .sort((a, b) => a.depth - b.depth || a.node.id.localeCompare(b.node.id));
  const files = [...new Set(dependents.map((d) => d.node.path).filter((p): p is string => Boolean(p)))].sort();
  const tests = [...new Set(
    dependents
      .filter((d) => d.node.path && (d.node.test || isTestPath(d.node.path)))
      .map((d) => d.node.path as string),
  )].sort();
  return {
    protocol: GRAPH_PROTOCOL,
    target,
    dependents,
    files,
    tests,
    summary: `Changing ${target.label} can affect ${dependents.length} node(s) across ${files.length} file(s)${tests.length > 0 ? `, including ${tests.length} test file(s)` : ""}.`,
  };
}

/** Compact blast summary for hold payloads. Counts only; the full report is Pro. */
export function blastSummaryForFile(root: string, file: string): { dependents: number; files: number; tests: number; summary: string } | null {
  const graph = loadGraph(root);
  if (!graph) return null;
  try {
    const blast = blastRadius(graph, file);
    if (blast.dependents.length === 0) return null;
    return {
      dependents: blast.dependents.length,
      files: blast.files.length,
      tests: blast.tests.length,
      summary: `Blast radius: ${blast.dependents.length} dependent(s) in ${blast.files.length} file(s)${blast.tests.length > 0 ? ` (${blast.tests.length} test)` : ""}. Full report: ctc graph blast-radius ${file} (Pro).`,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- diff / drift

export interface GraphDiff {
  protocol: typeof GRAPH_PROTOCOL;
  addedNodes: GraphNode[];
  removedNodes: GraphNode[];
  addedEdges: GraphEdge[];
  removedEdges: GraphEdge[];
  drift: {
    newPackages: string[];
    newCrossDirectoryEdges: GraphEdge[];
    godNodeGrowth: Array<{ id: string; before: number; after: number }>;
    summary: string;
  };
}

function degrees(graph: CodeGraph): Map<string, number> {
  const out = new Map<string, number>();
  for (const edge of graph.edges) {
    out.set(edge.from, (out.get(edge.from) ?? 0) + 1);
    out.set(edge.to, (out.get(edge.to) ?? 0) + 1);
  }
  return out;
}

export function diffGraphs(before: CodeGraph, after: CodeGraph): GraphDiff {
  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const afterNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const edgeKey = (e: GraphEdge): string => `${e.from}\0${e.to}\0${e.kind}`;
  const beforeEdges = new Map(before.edges.map((e) => [edgeKey(e), e]));
  const afterEdges = new Map(after.edges.map((e) => [edgeKey(e), e]));
  const addedNodes = after.nodes.filter((n) => !beforeNodes.has(n.id));
  const removedNodes = before.nodes.filter((n) => !afterNodes.has(n.id));
  const addedEdges = after.edges.filter((e) => !beforeEdges.has(edgeKey(e)));
  const removedEdges = before.edges.filter((e) => !afterEdges.has(edgeKey(e)));

  const dirOf = (node: GraphNode | undefined): string => (node?.path ? path.posix.dirname(node.path) : "");
  const newCrossDirectoryEdges = addedEdges.filter((edge) => {
    const from = afterNodes.get(edge.from);
    const to = afterNodes.get(edge.to);
    return from?.path && to?.path && dirOf(from) !== dirOf(to) && edge.kind !== "contains";
  });
  const beforeDegree = degrees(before);
  const afterDegree = degrees(after);
  const godNodeGrowth = [...afterDegree.entries()]
    .map(([id, afterCount]) => ({ id, before: beforeDegree.get(id) ?? 0, after: afterCount }))
    .filter((item) => item.after - item.before >= 5)
    .sort((a, b) => (b.after - b.before) - (a.after - a.before))
    .slice(0, 10);
  const newPackages = addedNodes.filter((n) => n.kind === "package").map((n) => n.name);
  return {
    protocol: GRAPH_PROTOCOL,
    addedNodes,
    removedNodes,
    addedEdges,
    removedEdges,
    drift: {
      newPackages,
      newCrossDirectoryEdges,
      godNodeGrowth,
      summary:
        `+${addedNodes.length}/-${removedNodes.length} nodes, +${addedEdges.length}/-${removedEdges.length} edges; ` +
        `${newPackages.length} new package(s), ${newCrossDirectoryEdges.length} new cross-directory edge(s), ` +
        `${godNodeGrowth.length} fast-growing hub(s).`,
    },
  };
}

// ---------------------------------------------------------------- rendering

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderGraphReport(graph: CodeGraph): string {
  const degree = degrees(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const hubs = [...degree.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
  // Communities: directory clusters of files (simple, deterministic).
  const clusters = new Map<string, number>();
  for (const node of graph.nodes) {
    if (!node.path || node.kind === "symbol") continue;
    const dir = path.posix.dirname(node.path);
    clusters.set(dir, (clusters.get(dir) ?? 0) + 1);
  }
  const topClusters = [...clusters.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const surprising = graph.edges
    .filter((edge) => {
      const from = byId.get(edge.from);
      const to = byId.get(edge.to);
      return from?.path && to?.path && edge.kind !== "contains"
        && path.posix.dirname(from.path).split("/")[0] !== path.posix.dirname(to.path).split("/")[0];
    })
    .slice(0, 15);
  const lines = [
    `# VectorCTC graph report — ${graph.rootName}`,
    "",
    `Generated ${graph.generatedAt} by VectorCTC (local, deterministic, no LLM).`,
    "",
    `- Files: ${graph.stats.files} · Symbols: ${graph.stats.symbols} · Packages: ${graph.stats.packages} · Docs: ${graph.stats.docs} · Configs: ${graph.stats.configs}`,
    `- Edges: ${graph.stats.edges} (${graph.stats.extracted} EXTRACTED, ${graph.stats.inferred} INFERRED)`,
    "",
    "## Hub nodes (most connected)",
    "",
    ...hubs.map(([id, count]) => `- \`${byId.get(id)?.label ?? id}\` — ${count} connections`),
    "",
    "## Clusters (by directory)",
    "",
    ...topClusters.map(([dir, count]) => `- \`${dir}/\` — ${count} file(s)`),
    "",
    "## Surprising connections (cross-area edges)",
    "",
    ...(surprising.length > 0
      ? surprising.map((edge) => `- \`${byId.get(edge.from)?.label ?? edge.from}\` ${edge.kind} \`${byId.get(edge.to)?.label ?? edge.to}\` (${edge.provenance})`)
      : ["- None found."]),
    "",
    "## Suggested questions",
    "",
    ...hubs.slice(0, 5).map(([id]) => `- What breaks if \`${byId.get(id)?.name ?? id}\` changes?  (\`ctc graph blast-radius ${byId.get(id)?.name ?? id}\`, Pro)`),
    "- How does the entry point reach the data layer?  (`ctc graph path <a> <b>`)",
    "",
    "Query instead of grepping: `ctc graph query \"<symbol or question>\"`, `ctc graph explain <symbol>`.",
    "",
  ];
  return lines.join("\n");
}

export function renderGraphHtml(graph: CodeGraph): string {
  const degree = degrees(graph);
  const shown = [...graph.nodes]
    .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0))
    .slice(0, 400);
  const shownIds = new Set(shown.map((n) => n.id));
  const data = JSON.stringify({
    nodes: shown.map((n) => ({ id: n.id, kind: n.kind, name: n.name, label: n.label, degree: degree.get(n.id) ?? 0 })),
    edges: graph.edges.filter((e) => shownIds.has(e.from) && shownIds.has(e.to))
      .map((e) => ({ from: e.from, to: e.to, kind: e.kind, provenance: e.provenance })),
  }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>VectorCTC graph — ${escapeHtml(graph.rootName)}</title>
<style>body{font-family:system-ui,sans-serif;margin:0;background:#101418;color:#e8edf2}header{padding:12px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}input{background:#1b222b;color:#e8edf2;border:1px solid #39434f;border-radius:6px;padding:6px 10px;min-width:260px}#wrap{display:flex;height:calc(100vh - 58px)}svg{flex:1}#side{width:320px;overflow:auto;border-left:1px solid #39434f;padding:12px}circle{cursor:pointer}text{fill:#c9d4e0;font-size:9px;pointer-events:none}.dim{opacity:.12}</style></head>
<body><header><strong>VectorCTC graph — ${escapeHtml(graph.rootName)}</strong><span>${graph.stats.files} files · ${graph.stats.symbols} symbols · ${graph.stats.edges} edges (top ${shown.length} nodes shown)</span><input id="q" type="search" placeholder="Search nodes…"></header>
<div id="wrap"><svg id="g"></svg><div id="side">Click a node for its connections. EXTRACTED edges are stated in source; INFERRED edges were resolved by VectorCTC.</div></div>
<script>const DATA=${data};const svg=document.getElementById('g'),side=document.getElementById('side');
const W=()=>svg.clientWidth,H=()=>svg.clientHeight;const pos=new Map();
DATA.nodes.forEach((n,i)=>{const a=(i/DATA.nodes.length)*Math.PI*2;const r=Math.min(W(),H())/2-40;pos.set(n.id,{x:W()/2+Math.cos(a)*r*(0.45+0.55*((i*37)%10)/10),y:H()/2+Math.sin(a)*r*(0.45+0.55*((i*53)%10)/10)});});
const NS='http://www.w3.org/2000/svg';const colors={file:'#7cc7ff',symbol:'#ffd479',package:'#c792ea',doc:'#9ccc65',config:'#ff8a80'};
for(const e of DATA.edges){const a=pos.get(e.from),b=pos.get(e.to);if(!a||!b)continue;const l=document.createElementNS(NS,'line');l.setAttribute('x1',a.x);l.setAttribute('y1',a.y);l.setAttribute('x2',b.x);l.setAttribute('y2',b.y);l.setAttribute('stroke',e.provenance==='EXTRACTED'?'#4a5a6a':'#33404d');l.dataset.from=e.from;l.dataset.to=e.to;svg.appendChild(l);}
for(const n of DATA.nodes){const p=pos.get(n.id);const c=document.createElementNS(NS,'circle');c.setAttribute('cx',p.x);c.setAttribute('cy',p.y);c.setAttribute('r',Math.min(14,3+Math.sqrt(n.degree)*1.6));c.setAttribute('fill',colors[n.kind]||'#ccc');c.dataset.id=n.id;c.dataset.label=n.label.toLowerCase();
c.addEventListener('click',()=>{const rel=DATA.edges.filter(e=>e.from===n.id||e.to===n.id);side.innerHTML='<h3>'+n.label.replace(/</g,'&lt;')+'</h3><p>'+n.kind+' · '+n.degree+' connections</p>'+rel.slice(0,60).map(e=>'<div>'+(e.from===n.id?'→ ':'← ')+e.kind+' '+(e.from===n.id?e.to:e.from).replace(/</g,'&lt;')+' <em>'+e.provenance+'</em></div>').join('');});
svg.appendChild(c);const t=document.createElementNS(NS,'text');t.setAttribute('x',p.x+6);t.setAttribute('y',p.y+3);t.textContent=n.degree>=8?n.name:'';svg.appendChild(t);}
document.getElementById('q').addEventListener('input',ev=>{const q=ev.target.value.toLowerCase();document.querySelectorAll('circle').forEach(c=>c.classList.toggle('dim',q&&!c.dataset.label.includes(q)));});
</script></body></html>
`;
}
