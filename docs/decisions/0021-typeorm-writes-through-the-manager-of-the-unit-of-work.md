---
title: "ADR-0021: TypeORM writes go through the manager of the unit of work"
owner: JSisques
sources:
  - src/typeorm/**
  - src/shared/scoped-unit-of-work.ts
verified: c285564
status: current
---

# ADR-0021: TypeORM writes go through the manager of the unit of work

- **Status:** Accepted
- **Date:** 2026-12-24

## Decision

`/typeorm` supports TypeORM 1 on PostgreSQL, as an optional peer. The application configures it with `@nestjs/typeorm`, and the module only injects the default `DataSource`. `TypeOrmUnitOfWork.manager` gives the `EntityManager` of the running transaction. The unit of work runs `select 1` before it commits, and before each nested run.

## Context

TypeORM keeps no transaction in the context, unlike MikroORM: a `Repository` that the application injects writes outside the running one. The kit could patch the `DataSource` so that it joins, but that depends on the internals of TypeORM and changes what the rest of the application gets from it.

PostgreSQL aborts a transaction when a statement fails, and answers its COMMIT with a rollback that is not an error. TypeORM 1.1.4 does not reject it, so a command whose handler caught the error would succeed with nothing stored. When the SAVEPOINT of a nested run fails for that reason, TypeORM rolls back the whole transaction, and what the outer work writes next is committed on its own.

## Consequences

- An application that writes through an injected `Repository` inside a command is not protected. The README warns of it.
- A write that is not awaited before its run fails can still be stored, as with any transaction of TypeORM.
- Each command and each nested run pays one more round trip to the database.
- Both units of work share `ScopedUnitOfWork`, internal to the package: the nested runs and `afterCommit` behave the same.
- `TypeOrmWriteRepository` locks the row of the aggregate and then compares its version, instead of checking it in the `WHERE` of an update as [ADR-0012](0012-the-outbox-and-inbox-share-the-transaction.md) says. A conflict surfaces at `save` all the same.
- Its tests run against PostgreSQL 18 in a container, as in ADR-0011.
