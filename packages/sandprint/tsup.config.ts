import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: {
      index: "src/index.ts",
      "drizzle/index": "src/drizzle/index.ts",
      "drizzle/pg": "src/drizzle/pg.ts",
      "drizzle/mysql": "src/drizzle/mysql.ts",
      "drizzle/sqlite": "src/drizzle/sqlite.ts",
      "prisma/index": "src/prisma/index.ts",
      "typeorm/index": "src/typeorm/index.ts",
      "connectors/index": "src/connectors/index.ts",
      "better-auth/index": "src/better-auth/index.ts",
      "better-auth/client": "src/better-auth/client.ts",
    },
    format: ["esm", "cjs"],
    dts: true,
    clean: true,
    sourcemap: true,
    external: ["drizzle-orm", "typeorm", "@aws-sdk/client-s3", "better-auth"],
  },
  {
    entry: { "cli/index": "src/cli/index.ts" },
    format: ["esm"],
    banner: { js: "#!/usr/bin/env node" },
    sourcemap: true,
    external: ["drizzle-orm", "typeorm", "jiti", "@electric-sql/pglite"],
  },
]);
