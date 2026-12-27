---
title: TypeORM persistence
owner: JSisques
sources:
  - src/typeorm/**
  - src/shared/scoped-unit-of-work.ts
  - src/shared/write-aggregate.ts
  - src/shared/sql-*.ts
  - src/shared/messaging-tokens.ts
verified: c285564
status: current
---

# TypeORM persistence

`TypeOrmPersistenceModule` implements the unit of work, the repositories, the outbox, the inbox, the event store and the dead letter queue of ddd-kit with TypeORM 1 on PostgreSQL ([ADR-0012](../../decisions/0012-the-outbox-and-inbox-share-the-transaction.md), [ADR-0015](../../decisions/0015-event-store-appends-run-one-at-a-time.md), [ADR-0021](../../decisions/0021-typeorm-writes-through-the-manager-of-the-unit-of-work.md)). For usage, see [`/typeorm` in the README](../../../README.md#typeorm).

| Component | Responsibility | Code |
|---|---|---|
| `TypeOrmPersistenceModule` | Global module; provides the unit of work, its middleware, the outbox, the inbox, the event store and the dead letter queue | `src/typeorm/typeorm.module.ts` |
| Tokens | `UNIT_OF_WORK`, `UNIT_OF_WORK_MIDDLEWARE`, `OUTBOX`, `INBOX`, `EVENT_STORE`, `DEAD_LETTER_QUEUE` | `src/typeorm/tokens.ts`, `src/shared/messaging-tokens.ts` |
| `TypeOrmUnitOfWork` | `run` over the transactions of TypeORM, and `manager` | `src/typeorm/typeorm-unit-of-work.ts` |
| `TypeOrmWriteRepository` | Saves and deletes aggregates with a version check, and publishes their events after the commit | `src/typeorm/typeorm-write-repository.ts`, `src/typeorm/aggregate-tree.ts`, `src/typeorm/to-row.ts` |
| `TypeOrmReadRepository` | Finds views by id or `Criteria` | `src/typeorm/typeorm-read-repository.ts`, `src/typeorm/criteria-to-query.ts` |
| `TypeOrmOutbox`, `TypeOrmInbox`, `TypeOrmDeadLetterQueue` | The ports over their tables | `src/typeorm/typeorm-outbox.ts`, `src/typeorm/typeorm-inbox.ts`, `src/typeorm/typeorm-dead-letter-queue.ts` |
| `TypeOrmEventStore` | Appends events to streams with a version check, and reads one stream or all of them | `src/typeorm/typeorm-event-store.ts` |
| `TypeOrmHealthIndicator` | Runs `select 1` for the readiness of [health](../health/README.md), when the `health` option is on | `src/typeorm/typeorm.health-indicator.ts`, `src/shared/sql-health-indicator.ts` (shared with `/mikro-orm`) |
| `OutboxMessageEntity`, `InboxMessageEntity`, `StoredEventEntity`, `DeadLetterMessageEntity` | The four tables, for the migrations of the application | `src/typeorm/outbox-message.entity.ts`, `src/typeorm/inbox-message.entity.ts`, `src/typeorm/stored-event.entity.ts`, `src/typeorm/dead-letter-message.entity.ts` |
| `SqlOutbox`, `SqlInbox`, `SqlEventStore`, `SqlDeadLetterQueue` | The SQL of those ports, shared with `/mikro-orm` over `ISqlSession` | `src/shared/sql-outbox.ts`, `src/shared/sql-inbox.ts`, `src/shared/sql-event-store.ts`, `src/shared/sql-dead-letter-queue.ts`, `src/typeorm/typeorm-session.ts` |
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
- **The outbox, the inbox, the event store and the dead letter queue ask a query runner**, not `manager.query`, which answers an UPDATE or a DELETE with another shape. The shared SQL has `?` placeholders, which their session numbers.
- **Appends to the event store run one at a time**, also with those of `/mikro-orm` on the same table: the lock is taken on the id of the table.
- **Their tables are those of `/mikro-orm`**, which `src/typeorm/tables.spec.ts` compares in PostgreSQL.

## Depends on / used by

- Uses: ddd-kit (`application`, `domain`, `infrastructure`), `typeorm`, `@nestjs/common` and PostgreSQL. It loads neither pino nor `@nestjs/typeorm` (`src/cqrs/imports.spec.ts`).
- Used by: the application. Its middleware plugs into [cqrs](../cqrs/README.md), and [messaging](../messaging/README.md) takes its port tokens.

## See also

[Errors](../../operations/errors.md)
