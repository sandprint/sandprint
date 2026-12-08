# Contributing

## Setup

Needs Node.js 24 or newer (26 is in `.nvmrc`) and pnpm. Run `corepack enable` once.

```bash
git clone https://github.com/sandprint/sandprint.git
cd sandprint
pnpm install
```

| Command | What it does |
|---|---|
| `pnpm test` | Run all tests. They use PGlite and sql.js, so no Docker is needed |
| `pnpm test:watch` | Run tests again on every change |
| `pnpm typecheck` | Check types |
| `pnpm build` | Build into `packages/sandprint/dist` |
| `pnpm dev` | Build again on every change |
| `pnpm clean` | Remove build output |
| `pnpm reset` | Remove build output and `node_modules`, then install again |

Try the CLI from the build:

```bash
pnpm build
node packages/sandprint/dist/cli/index.js --help
```

Try the package in another app before a release:

```bash
cd packages/sandprint
pnpm pack
# then in the other app:
npm install /path/to/sandprint-<version>.tgz
```

## Rules for changes

- Fixes must be general. Never add a rule for one project's table or column names.
- Every fix gets a test on a made-up schema in `packages/sandprint/test`.
- Run the harnesses when you change `init` or `erase`:
  - `harness/public-schemas`: runs `init` on real open-source schemas and compares with reviewed results
  - `harness/real-apps`: erases a user on real apps with real Postgres and checks nothing is left

## Checks on GitHub

- **CI** runs on every push and pull request: typecheck, tests, build and a package check, on Node 22, 24 and 26.
- **Conflicts**: when a pull request conflicts with `main`, it becomes a draft with a `has conflicts` label until the conflict is fixed.
- **Public schemas** runs every Monday.

## Release

Releases publish to npm only when a GitHub release is created by hand. Pushing code never publishes.

1. Set the version in `packages/sandprint/package.json` and in `VERSION` in `packages/sandprint/src/core/sandprint.ts`, and merge that.
2. On GitHub, create a release with a tag that matches the version, like `v0.0.6`.
3. The Release workflow tests, builds, checks the package and publishes with provenance. A tag with a dash, like `v0.1.0-beta.1`, publishes under `next` instead of `latest`.

npm never accepts a version number twice, even after it is removed. Tags cannot be moved or deleted either. If a release fails before publishing, use the next number.
