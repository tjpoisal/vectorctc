import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { URL } from "node:url";

// npm bin targets must remain directly executable in the packed artifact.
const root = new URL("../", import.meta.url);
const dist = new URL("../dist/", import.meta.url);
chmodSync(new URL("index.js", dist), 0o755);

// Keep runtime data inside the dist-only npm allowlist.
const dataDir = new URL("data/", root);
const packagedDataDir = new URL("data/", dist);
const grammarDir = new URL("grammars/", packagedDataDir);
mkdirSync(grammarDir, { recursive: true });
for (const name of ["tree-sitter-python.wasm.b64", "tree-sitter-go.wasm.b64"]) {
  copyFileSync(new URL(`grammars/${name}`, dataDir), new URL(name, grammarDir));
}
copyFileSync(new URL("osv-seed.json", dataDir), new URL("osv-seed.json", packagedDataDir));
