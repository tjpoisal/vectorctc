import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerLicenseCommands } from "../src/cli/license.js";

afterEach(() => { vi.unstubAllEnvs(); });

describe("checkout CLI offer", () => {
  async function render(tier: "pro" | "team") {
    const program = new Command();
    let output = "";
    registerLicenseCommands(program, {
      root: () => process.cwd(),
      out: (text) => { output += text; },
      fail: (message) => { throw new Error(message); },
    });
    await program.parseAsync(["pro", "checkout", tier], { from: "user" });
    return output;
  }
  it("shows approved monthly and annual Pro and Team prices without claiming live availability", async () => {
    vi.stubEnv("VECTORCTC_CHECKOUT_URL_PRO", "");
    vi.stubEnv("VECTORCTC_CHECKOUT_URL_TEAM", "");
    const pro = await render("pro");
    const team = await render("team");
    expect(pro).toContain("$24/developer/month or $228/developer/year");
    expect(team).toContain("$49/seat/month or $468/seat/year");
    expect(pro).toContain("current purchase availability");
    expect(team).toContain("current purchase availability");
    expect(pro).not.toContain("$19");
    expect(team).not.toContain("$39");
  });
  it("retains an explicitly configured checkout link", async () => {
    vi.stubEnv("VECTORCTC_CHECKOUT_URL_PRO", "https://example.test/pro");
    expect(await render("pro")).toContain("https://example.test/pro");
  });
});
