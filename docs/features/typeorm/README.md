---
title: TypeORM persistence
owner: JSisques
sources:
  - src/typeorm/**
  - src/shared/scoped-unit-of-work.ts
  - src/shared/write-aggregate.ts
verified: fdd64a2
status: current
---

# TypeORM persistence

`TypeOrmPersistenceModule` implements the unit of work and the repositories of ddd-kit with TypeORM 1 on PostgreSQL ([ADR-0021](../../decisions/0021-typeorm-writes-through-the-manager-of-the-unit-of-work.md)). For usage, see [`/typeorm` in the README](../../../README.md#typeorm).

| Component | Responsibility | Code |
|---|---|---|
| `TypeOrmPersistenceModule` | Global module; provides the unit of work and its middleware | `src/typeorm/typeorm.module.ts` |
| Tokens | `UNIT_OF_WORK`, `UNIT_OF_WORK_MIDDLEWARE` | `src/typeorm/tokens.ts` |
| `TypeOrmUnitOfWork` | `run` over the transactions of TypeORM, and `manager` | `src/typeorm/typeorm-unit-of-work.ts` |
| `TypeOrmWriteRepository` | Saves and deletes aggregates with a version check, and publishes their events after the commit | `src/typeorm/typeorm-write-repository.ts`, `src/typeorm/aggregate-tree.ts`, `src/typeorm/to-row.ts` |
| `TypeOrmReadRepository` | Finds views by id or `Criteria` | `src/typeorm/typeorm-read-repository.ts`, `src/typeorm/criteria-to-query.ts` |
| `writeAggregate` | Stamps, stores, publishes and clears, shared with `/mikro-orm` | `src/shared/write-aggregate.ts` |
| `ScopedUnitOfWork` | Nested runs and `afterCommit`, shared with `/mikro-orm` | `src/shared/scoped-unit-of-work.ts` |

## Design notes

- **The application configures TypeORM.** The module only injects the default `DataSource`.
- **Nothing joins the transaction by itself.** TypeORM keeps none in the context, so writes go through `manager`, which throws in code that outlived its run.
- **Every write is awaited before its run ends.** TypeORM would send the pending ones after the rollback, and commit them.
- **An aborted transaction is a failure.** `select 1` fails in one, and TypeORM would take the answer of its COMMIT for a success.
- **A nested run must be awaited.** A second one at the same time is rejected, because both would share a connection.
- **The row of the aggregate is locked before its version is compared**, and before anything is written. A new id takes an advisory lock instead.
- **Children are stored level by level, without the cascades of TypeORM**, which take a child from another aggregate with no error, and delete one that moves to another parent. New child ids are locked and looked for before anything is written.
- **An embedded object is completed with nulls** before `save`, which would keep the columns it does not have.
- **`findByCriteria` selects the ids first**, grouped by root row, and then loads those rows: a join that filters or sorts neither cuts nor repeats them.
- **Only names found in the metadata reach the SQL text.** Values and the keys inside a JSON column are parameters.

## Depends on / used by

- Uses: ddd-kit (`application`, `domain`, `infrastructure`), `typeorm`, `@nestjs/common` and PostgreSQL. It loads neither pino nor `@nestjs/typeorm` (`src/cqrs/imports.spec.ts`).
- Used by: the application. Its middleware plugs into [cqrs](../cqrs/README.md).

## See also

[Errors](../../operations/errors.md)
