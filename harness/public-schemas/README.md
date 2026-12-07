# Public schema harness

Runs `sandprint init --json` on real open-source projects and compares the result with a reviewed copy. It shows what `init` gets wrong on real schemas, and stops a rule change from quietly breaking a project that worked before.

## Run it

```sh
pnpm build
node harness/public-schemas/run.mjs              # all targets
node harness/public-schemas/run.mjs zero tooljet # some targets
node harness/public-schemas/run.mjs --update     # save new results
```

Projects are cloned into `harness/public-schemas/.work` (ignored by git) and installed once. The first run takes a few minutes.

CI runs it every Monday and on demand, not on pull requests, since it downloads other projects.

## Rules

- Each target is pinned to a commit in `targets.json`, so results only change when Sandprint changes.
- `results/` holds Sandprint's output only, plus the repo link, commit and license. Never the project's code.
- When `init` gets something wrong, fix it with a general rule and a test on a made-up schema in `packages/sandprint/test/`. No project names in Sandprint's code.
- When a result changes, read the diff. If the new result is better, run with `--update` and commit it. If not, fix the rule.

## Add a project

Add an entry to `targets.json`:

| Field | Meaning |
|---|---|
| `name` | Result file name |
| `repo`, `commit`, `license` | GitHub repo, pinned commit, license |
| `orm` | `drizzle`, `prisma` or `typeorm` |
| `dir` | Folder inside the repo to run in. Default: the repo root |
| `setup` | Shell steps run once in `dir`. Install with `--ignore-scripts`. Prisma projects need none |
| `sparse` | Paths to check out, when only a few files are needed, like a Prisma schema |
| `env`, `node` | Extra environment variables and Node flags for `init` |
| `args` | Arguments for `sandprint init` |

Then run it with `--update`, review the result by hand, and commit it.

TypeORM projects that load entities by file pattern need built code. Run the project's build in `setup` and point `--data-source` at the file in `dist/`. Projects with path aliases need `"node": ["-r", "tsconfig-paths/register"]`.

The harness runs code from these projects. It has no secrets and read-only access in CI. Only add projects you would run on your own machine.
