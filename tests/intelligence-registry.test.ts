import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { lookupNpmPackage, verifyRegistry, verifyTechnology } from "../src/intelligence/registry.js";
import type { TechnologySelection } from "../src/intelligence/schemas.js";

const NPM_REACT = "https://registry.npmjs.org/react";
const OSV_URL = "https://api.osv.dev/v1/query";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ctc-registry-"));
}

function selection(overrides: Partial<TechnologySelection> = {}): TechnologySelection {
  return {
    id: "react",
    name: "React",
    category: "frontend",
    version: "",
    verified: false,
    license: "",
    notes: "",
    alternatives: [],
    ...overrides,
  };
}

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "react",
    version: "18.3.1",
    license: "MIT",
    repository: { type: "git", url: "git+https://github.com/facebook/react.git" },
    dist: { tarball: "https://registry.npmjs.org/react/-/react-18.3.1.tgz" },
    engines: { node: ">=0.10.0" },
    ...overrides,
  };
}

function packument(entry: Record<string, unknown>): Record<string, unknown> {
  const version = String(entry.version);
  return { name: entry.name, "dist-tags": { latest: version }, versions: { [version]: entry } };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function stubFetch(handler: (url: string, init?: Parameters<typeof fetch>[1]) => Response | Promise<Response>) {
  const mock = vi.fn(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("npm and OSV lookups", () => {
  it("supports scoped names and dist-tags", async () => {
    const mock = stubFetch((url) => {
      if (url === "https://registry.npmjs.org/@scope%2Fpkg/latest") {
        return jsonResponse(manifest({ name: "@scope/pkg", version: "2.0.0", license: "Apache-2.0" }));
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const result = await lookupNpmPackage("@scope/pkg", "latest");
    expect(mock).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.name).toBe("@scope/pkg");
    expect(result.resolvedVersion).toBe("2.0.0");
    expect(result.license).toBe("Apache-2.0");
  });
});

describe("verifyTechnology", () => {
  it("marks a technology verified when npm returns a license and version", async () => {
    stubFetch((url) => {
      if (url === NPM_REACT) return jsonResponse(packument(manifest()));
      if (url === OSV_URL) return jsonResponse({ vulns: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const result = await verifyTechnology(selection());
    expect(result.verified).toBe(true);
    expect(result.version).toBe("18.3.1");
    expect(result.license).toBe("MIT");
    expect(result.notes).toMatch(/Verified via npm registry/);
    expect(result.notes).toMatch(/vulnerabilities: 0 known advisory/);
    expect(result.notes).toMatch(/Checked /);
  });

  it("fails verification when npm omits license metadata", async () => {
    stubFetch((url) => {
      if (url === NPM_REACT) {
        const entry = manifest();
        delete entry.license;
        return jsonResponse(packument(entry));
      }
      if (url === OSV_URL) return jsonResponse({ vulns: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const result = await verifyTechnology(selection());
    expect(result.verified).toBe(false);
    expect(result.license).toBe("");
    expect(result.notes).toMatch(/license metadata missing/);
  });

  it("fails closed on an npm 404 without claiming the package is safe", async () => {
    const mock = stubFetch((url) => {
      if (url.startsWith("https://registry.npmjs.org/")) return jsonResponse({ error: "Not found" }, 404);
      return jsonResponse({ vulns: [] });
    });
    const result = await verifyTechnology(selection());
    expect(result.verified).toBe(false);
    expect(result.license).toBe("");
    expect(result.notes).toMatch(/npm lookup failed/);
    expect(result.notes).not.toMatch(/safe/i);
    expect(result.notes).not.toMatch(/vulnerabilities: 0/);
    expect(mock.mock.calls.some(([input]) => String(input).includes("api.osv.dev"))).toBe(false);
  });

  it("reports vulnerabilities as unknown when the OSV query fails", async () => {
    stubFetch((url) => {
      if (url === NPM_REACT) return jsonResponse(packument(manifest()));
      if (url === OSV_URL) return jsonResponse({ error: "unavailable" }, 503);
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const result = await verifyTechnology(selection());
    expect(result.verified).toBe(true);
    expect(result.notes).toMatch(/vulnerabilities: unknown/);
    expect(result.notes).not.toMatch(/vulnerabilities: 0/);
    expect(result.notes).not.toMatch(/no known/i);
  });

  it("does not verify non-npm technologies", async () => {
    const mock = stubFetch(() => jsonResponse({ error: "should not be called" }, 500));
    const result = await verifyTechnology(selection({ id: "postgres", name: "PostgreSQL", category: "database" }));
    expect(result.verified).toBe(false);
    expect(result.notes).toMatch(/no npm registry mapping/);
    expect(mock).not.toHaveBeenCalled();
  });
});

describe("verifyRegistry", () => {
  it("persists results and serves them from cache offline with cache age", async () => {
    const root = tempRoot();
    stubFetch((url) => {
      if (url === NPM_REACT) return jsonResponse(packument(manifest()));
      if (url === OSV_URL) return jsonResponse({ vulns: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const online = await verifyRegistry(root, { ids: ["react"] });
    expect(online.ok).toBe(true);
    expect(online.summary.requested).toBe(1);
    expect(online.summary.verified).toBe(1);
    expect(fs.existsSync(path.join(root, ".ctc", "intelligence", "registry", "react.json"))).toBe(true);

    const mock = stubFetch(() => {
      throw new Error("network disabled");
    });
    const offline = await verifyRegistry(root, { ids: ["react"], offline: true });
    expect(mock).not.toHaveBeenCalled();
    expect(offline.offline).toBe(true);
    expect(offline.results[0]?.verified).toBe(true);
    expect(offline.results[0]?.cacheAgeMs).not.toBeNull();
    expect(offline.results[0]?.notes).toMatch(/Offline mode/);
    expect(offline.results[0]?.notes).toMatch(/age /);
  });

  it("never calls the network when offline with no cache", async () => {
    const root = tempRoot();
    const mock = stubFetch(() => {
      throw new Error("network disabled");
    });
    const offline = await verifyRegistry(root, { ids: ["react"], offline: true });
    expect(mock).not.toHaveBeenCalled();
    expect(offline.summary.failed).toBe(1);
    expect(offline.results[0]?.verified).toBe(false);
    expect(offline.results[0]?.notes).toMatch(/no cached result/);
  });
});
