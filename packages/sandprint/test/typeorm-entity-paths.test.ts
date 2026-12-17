import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { entityPatterns, runInit, typeormScriptDataSource } from "../src/init/run.js";

describe("TypeORM data sources that load entities by file pattern", () => {
  const dir = join(__dirname, ".tmp-typeorm-paths");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function project() {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "dist/entities"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { typeorm: "typeorm-ts-node-esm -d ./dist/data-source.js" } }));
    const source = `const { DataSource } = require("typeorm");
module.exports.AppDataSource = new DataSource({ type: "postgres", host: "localhost", entities: [__dirname + "/entities/*.entity.js"] });
`;
    writeFileSync(join(dir, "src/data-source.js"), source);
    writeFileSync(join(dir, "dist/data-source.js"), source);
    writeFileSync(
      join(dir, "dist/entities/user.entity.js"),
      `const { EntitySchema } = require("typeorm");
module.exports.User = new EntitySchema({ name: "User", tableName: "users", columns: { id: { type: "text", primary: true } } });
`,
    );
    writeFileSync(
      join(dir, "dist/entities/note.entity.js"),
      `const { EntitySchema } = require("typeorm");
module.exports.Note = new EntitySchema({
  name: "Note",
  tableName: "notes",
  columns: { id: { type: "text", primary: true }, createdById: { type: "text", name: "created_by_id", nullable: true } },
});
`,
    );
  }

  it("explains why the source data source finds no entities, and which file to use", async () => {
    project();
    const error = (await runInit({ cwd: dir, dataSource: "src/data-source.js", print: true }).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("src/data-source.js loads no entities");
    expect(error.message).toContain("entities/*.entity.js");
    expect(error.message).toContain("only match built .js files");
    expect(error.message).toContain("--data-source ./dist/data-source.js");
  });

  it("says the built data source is right when entities only load from built files", async () => {
    project();
    const result = await runInit({ cwd: dir, dataSource: "dist/data-source.js", print: true });
    expect(result.analysis.tables.map((t) => t.ref)).toContain("Note");
    expect(result.analysis.warnings[0]).toContain("That is right for this project");
  });

  it("reads entity patterns and the typeorm script", () => {
    expect(entityPatterns({ entities: ["a/*.js", class {}] })).toEqual(["a/*.js"]);
    expect(entityPatterns({ entities: { User: "x" } })).toEqual(["x"]);
    expect(entityPatterns({})).toEqual([]);
    project();
    expect(typeormScriptDataSource(dir)).toBe("./dist/data-source.js");
    expect(typeormScriptDataSource(join(dir, "missing"))).toBeUndefined();
  });
});
