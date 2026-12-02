import { chmodSync } from "node:fs";
import { URL } from "node:url";

// npm bin targets must remain directly executable in the packed artifact.
chmodSync(new URL("../dist/index.js", import.meta.url), 0o755);
