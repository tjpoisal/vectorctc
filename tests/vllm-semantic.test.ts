import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { semanticProviderFromEnv } from "../src/gate/semantic/config.js";
import { httpModelClient } from "../src/gate/semantic/provider.js";

const env = { CTC_SEMANTIC_PROVIDER: "vllm", CTC_SEMANTIC: "on", CTC_SEMANTIC_MODEL: "lastkv-evaluation" };

describe("explicit vLLM semantic review", () => {
  it("requires consent and a served model, and respects the off switch", () => {
    expect(semanticProviderFromEnv({ CTC_SEMANTIC_PROVIDER: "vllm", CTC_SEMANTIC_MODEL: "m", OPENAI_API_KEY: "ambient" }).enabled).toBe(false);
    expect(semanticProviderFromEnv({ ...env, CTC_SEMANTIC_MODEL: "" }).enabled).toBe(false);
    expect(semanticProviderFromEnv({ ...env, CTC_SEMANTIC: "off", CTC_SEMANTIC_API_KEY: "explicit" }).enabled).toBe(false);
    expect(semanticProviderFromEnv(env)).toMatchObject({ enabled: true, config: { provider: "vllm", apiKey: "", jsonMode: false } });
  });

  it("never borrows ambient vendor keys and requires explicit authentication over HTTPS remotely", () => {
    expect(semanticProviderFromEnv({ ...env, OPENAI_API_KEY: "openai-secret", ANTHROPIC_API_KEY: "anthropic-secret" })).toMatchObject({ enabled: true, config: { apiKey: "", provider: "vllm" } });
    for (const baseUrl of ["https://models.example/v1", "http://models.example/v1", "file:///tmp/model", "http://user:pass@localhost:8000/v1", "http://localhost:8000/v1?key=secret", "http://localhost:8000/v1#fragment", "invalid"]) {
      expect(semanticProviderFromEnv({ ...env, CTC_SEMANTIC_BASE_URL: baseUrl }).enabled).toBe(false);
    }
    expect(semanticProviderFromEnv({ ...env, CTC_SEMANTIC_BASE_URL: "http://models.example/v1", CTC_SEMANTIC_API_KEY: "key" }).enabled).toBe(false);
    expect(semanticProviderFromEnv({ ...env, CTC_SEMANTIC_BASE_URL: "https://models.example/v1", CTC_SEMANTIC_API_KEY: "key" })).toMatchObject({ enabled: true, config: { apiKey: "key" } });
    expect(semanticProviderFromEnv({ ...env, CTC_SEMANTIC_BASE_URL: "http://[::1]:8000/v1" }).enabled).toBe(true);
  });

  it("sends a bounded review to the configured server without a vendor key or automatic JSON-mode assumption", async () => {
    let observed: { url?: string; auth?: string; body?: unknown } = {};
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      req.on("end", () => {
        observed = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body) as unknown };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: '{"findings":[]}' } }] }));
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
      const selected = semanticProviderFromEnv({ ...env, CTC_SEMANTIC_BASE_URL: baseUrl, OPENAI_API_KEY: "must-not-leave" });
      if (!selected.enabled) throw new Error(selected.reason);
      expect(await httpModelClient(selected.config)({ system: "policy", user: "diff", timeoutMs: 1000 })).toBe('{"findings":[]}');
      expect(observed.url).toBe("/v1/chat/completions");
      expect(observed.auth).toBeUndefined();
      expect(observed.body).toEqual({ model: "lastkv-evaluation", temperature: 0, max_tokens: 1500, messages: [{ role: "system", content: "policy" }, { role: "user", content: "diff" }] });
    } finally {
      await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); });
    }
  });
});
