# Contributing

Thanks for helping. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). For a security problem, read [SECURITY.md](SECURITY.md) and do not open a public issue.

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
| `pnpm --filter sandprint test:coverage` | Run tests and show test coverage. CI fails if it drops below the minimum |
| `pnpm lint` | Check code style and common mistakes with Biome |
| `pnpm format` | Fix code style and safe lint issues with Biome |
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
- Add a line under `Unreleased` in [CHANGELOG.md](CHANGELOG.md) for anything users will notice. Mark breaking changes with **Breaking:**.
- Run `pnpm format` before you commit.
- Run the harnesses when you change `init` or `erase`:
  - `harness/public-schemas`: runs `init` on real open-source schemas and compares with reviewed results
  - `harness/real-apps`: erases a user on real apps with real Postgres and checks nothing is left

## Checks on GitHub

- **CI** runs on every push and pull request: lint, typecheck, tests with coverage, build and a package check, on Node 22, 24 and 26.
- **Scorecard** rates the repo's security practices every Monday and on every push to `main`.
- **Conflicts**: when a pull request conflicts with `main`, it becomes a draft with a `has conflicts` label until the conflict is fixed.
- **Public schemas** runs every Monday.

## Versioning

Sandprint follows [Semantic Versioning](https://semver.org/).

- **0.0.x (now):** early releases. Any release can break things.
- **0.x.y (from 0.1.0):** a minor bump (0.1 to 0.2) can break things, a patch bump (0.1.0 to 0.1.1) cannot.
- **1.0.0 and later:** only a major bump can break things.

## Release

Releases publish to npm only when a GitHub release is created by hand. Pushing code never publishes.

1. Move the `Unreleased` lines in `CHANGELOG.md` under a new heading with the version and date.
2. Set the version in `packages/sandprint/package.json` and in `VERSION` in `packages/sandprint/src/core/sandprint.ts`, and merge that.
3. On GitHub, create a release with a tag that matches the version, like `v0.0.6`.
4. The Release workflow tests, builds, checks the package and publishes with provenance. A tag with a dash, like `v0.1.0-beta.1`, publishes under `next` instead of `latest`.

npm never accepts a version number twice, even after it is removed. Tags cannot be moved or deleted either. If a release fails before publishing, use the next number.
