---
title: "ADR-0011: MikroORM comes first, as an optional peer tested against PostgreSQL"
owner: JSisques
sources:
  - package.json
  - vitest.config.ts
  - src/mikro-orm/mikro-orm.module.ts
verified: c285564
status: current
---

# ADR-0011: MikroORM comes first, as an optional peer tested against PostgreSQL

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

The first persistence module is `/mikro-orm`, for MikroORM 7 on PostgreSQL. `@mikro-orm/core` and `@mikro-orm/postgresql` are optional peers, from 7.2.6. The application configures MikroORM with `@mikro-orm/nestjs`; the module only injects `MikroORM`. Its tests run against PostgreSQL 18 in a container that `@testcontainers/postgresql` starts.

## Context

The next project of the owner uses MikroORM, so it comes before TypeORM. Its identity map and its transaction context cannot be checked against an in-memory database: the unit of work depends on savepoints and on separate connections.

PostgreSQL aborts a transaction when a statement fails, and answers its COMMIT with a rollback that is not an error. Before 7.2.6, MikroORM took that for a commit: a command whose handler caught the error succeeded with nothing stored. The kit asks for the version that rejects it instead of paying a check in each command.

## Consequences

- MikroORM needs Node.js `>=22.17`. The minimum of the kit does not change (ADR-0004), because the peers are optional. On an older Node.js, `vitest.config.ts` leaves the tests of `src/mikro-orm` out and says so.
- `pnpm check` is the same command everywhere and needs Docker. Without it the tests fail; they are not skipped.
- `/typeorm` has its own decision, [ADR-0021](0021-typeorm-writes-through-the-manager-of-the-unit-of-work.md).
