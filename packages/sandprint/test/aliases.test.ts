import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadModule, tsconfigAliases } from "../src/init/load.js";

describe("tsconfig path aliases", () => {
  const dir = join(__dirname, ".tmp-aliases");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function project(tsconfig: string) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "src/modules/billing"), { recursive: true });
    writeFileSync(join(dir, "tsconfig.json"), tsconfig);
    writeFileSync(join(dir, "src/modules/billing/plans.ts"), `export const plans = ["free", "team"];\n`);
    writeFileSync(join(dir, "src/shared.ts"), `export const shared = "yes";\n`);
    writeFileSync(
      join(dir, "sandprint.config.ts"),
      `import { plans } from "@modules/billing/plans";
import { shared } from "@shared";
export const loaded = { plans, shared };
`,
    );
  }

  it("lets the config import through wildcard and exact aliases", async () => {
    project(JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@modules/*": ["src/modules/*"], "@shared": ["src/shared.ts"] } } }));
    expect(tsconfigAliases(dir)).toEqual({ "@modules": join(dir, "src/modules"), "@shared": join(dir, "src/shared") });
    expect((await loadModule(dir, join(dir, "sandprint.config.ts"))).loaded).toEqual({ plans: ["free", "team"], shared: "yes" });
  });

  it("reads a tsconfig with comments and trailing commas", () => {
    project(`{
  // paths for the app
  "compilerOptions": {
    "baseUrl": "./src", /* everything lives in src */
    "paths": { "@modules/*": ["modules/*"], },
  },
}`);
    expect(tsconfigAliases(dir)["@modules"]).toBe(join(dir, "src/modules"));
  });

  it("returns nothing without a tsconfig or paths", () => {
    const empty = mkdtempSync(join(tmpdir(), "sandprint-aliases-"));
    expect(tsconfigAliases(empty)).toEqual({});
    writeFileSync(join(empty, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
    expect(tsconfigAliases(empty)).toEqual({});
    rmSync(empty, { recursive: true, force: true });
  });
});
