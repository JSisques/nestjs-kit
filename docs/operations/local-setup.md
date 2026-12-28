---
title: Local setup
owner: JSisques
sources:
  - package.json
  - tsconfig.json
  - vitest.config.ts
  - .github/workflows/ci.yml
verified: c55a88c
status: current
---

# Local setup

## Prerequisites

| Tool | Version | Source |
|---|---|---|
| Node.js | `^20.19.0 \|\| ^22.13.0 \|\| >=24` (CI uses 26, and the lowest version of each line) | `package.json:engines`, `.github/workflows/ci.yml` |
| pnpm | `12.30.1` | `package.json:packageManager` |
| Docker | Running | The tests of `src/mikro-orm`, `src/typeorm` and `src/jobs` start PostgreSQL 18, and those of `src/messaging` and `src/jobs` and one each of `src/mikro-orm` and `src/typeorm` start Redis 8, in containers that they remove |

## Install and check

```sh
pnpm install
pnpm check
```

Without Docker the tests fail. On a Node.js older than 22.17, which MikroORM needs, the tests of `src/mikro-orm` are left out with a message ([ADR-0011](../decisions/0011-mikro-orm-comes-first-as-an-optional-peer.md)). The same happens to `src/metrics` below 22.15 ([ADR-0014](../decisions/0014-metrics-use-opentelemetry-behind-a-token.md)), and to `src/messaging`, `src/jobs`, `src/typeorm` and the MikroORM tests of `src/tracing` below 22.19, which the client of the test containers needs. `/messaging` and `/jobs` themselves run on every Node.js of the kit.

`pnpm check` is what CI runs. It chains these scripts and stops at the first failure:

| Script | Does |
|---|---|
| `typecheck` | Type-checks `src`, `tests` and `vitest.config.ts` |
| `lint` | Lints with `@jsisques/eslint-config`; any warning fails |
| `test` | Runs every test once |
| `build` | Compiles `src` without specs to `dist`. It does not empty `dist` first |

CI repeats it on the lowest version of each Node.js line in `engines`. The `check-lowest-peers` job repeats it on the lowest versions in `peerDependencies`. Change the matrix of `ci.yml` when `engines` changes, change that job when a peer range changes, and add every new job to the `needs` of `ci-ok`, the job that the branch protection of `main` requires. CodeQL runs in its own workflow and is required apart.

## Add a module

1. Create `src/<module>/` with an `index.ts` that exports its public API, and put the tests next to the code (`*.spec.ts`).
2. Add the subpath to `exports` in `package.json`.
3. Add its third-party libraries to `peerDependencies`, marked as optional in `peerDependenciesMeta`, and to `devDependencies` ([ADR-0003](../decisions/0003-one-package-with-a-subpath-per-module.md)).
4. Update the module table of the [README](../../README.md) and the [roadmap](../../ROADMAP.md).
