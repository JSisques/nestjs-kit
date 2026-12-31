---
title: MikroORM persistence
owner: JSisques
sources:
  - src/mikro-orm/**
  - src/shared/scoped-unit-of-work.ts
  - src/shared/write-aggregate.ts
  - src/shared/sql-*.ts
  - src/shared/messaging-tokens.ts
verified: c285564
status: current
---

# MikroORM persistence

`MikroOrmPersistenceModule` implements the unit of work, the repositories, the outbox, the inbox, the event store and the dead letter queue of ddd-kit with MikroORM 7 on PostgreSQL ([ADR-0011](../../decisions/0011-mikro-orm-comes-first-as-an-optional-peer.md), [ADR-0012](../../decisions/0012-the-outbox-and-inbox-share-the-transaction.md), [ADR-0015](../../decisions/0015-event-store-appends-run-one-at-a-time.md)). For usage and options, see [`/mikro-orm` in the README](../../../README.md#mikro-orm).

## Components (C4 level 3)

```mermaid
flowchart TB
    subgraph app["Application"]
        handler["Command handler"]
        repos["Repositories that extend the kit's"]
        relay["OutboxRelay and message consumer"]
        sourced["EventSourcedRepository and projections"]
    end
    subgraph kit["/mikro-orm"]
        module["MikroOrmPersistenceModule"]
        uow["MikroOrmUnitOfWork"]
        write["MikroOrmWriteRepository"]
        read["MikroOrmReadRepository"]
        outbox["MikroOrmOutbox"]
        inbox["MikroOrmInbox"]
        deadLetters["MikroOrmDeadLetterQueue"]
        events["MikroOrmEventStore"]
    end
    orm["MikroORM of the application"]
    db[("PostgreSQL")]
    module -->|"Provides"| uow
    module -->|"Provides"| outbox
    module -->|"Provides"| inbox
    module -->|"Provides"| deadLetters
    module -->|"Provides"| events
    handler -->|"Loads and saves with"| repos
    handler -->|"Appends to"| outbox
    repos -->|"Extend"| write
    repos -->|"Extend"| read
    relay -->|"Claims entries from"| outbox
    relay -->|"Claims message ids in"| inbox
    relay -->|"Records what it gives up in"| deadLetters
    sourced -->|"Append to and read"| events
    write -->|"Runs in"| uow
    events -->|"Runs in"| uow
    uow -->|"Opens transactions of"| orm
    write -->|"Uses"| orm
    read -->|"Uses"| orm
    outbox -->|"Runs SQL through"| orm
    inbox -->|"Runs SQL through"| orm
    deadLetters -->|"Runs SQL through"| orm
    events -->|"Runs SQL through"| orm
    orm -->|"Reads and writes"| db
```

| Component | Responsibility | Code |
|---|---|---|
| `MikroOrmPersistenceModule` | Global module; provides the unit of work, the two middlewares, the outbox, the inbox, the event store and the dead letter queue | `src/mikro-orm/mikro-orm.module.ts` |
| Tokens | `UNIT_OF_WORK`, `UNIT_OF_WORK_MIDDLEWARE`, `ENTITY_MANAGER_MIDDLEWARE`, `OUTBOX`, `INBOX`, `EVENT_STORE`, `DEAD_LETTER_QUEUE` | `src/mikro-orm/tokens.ts`, `src/shared/messaging-tokens.ts` (shared with `/typeorm`) |
| `MikroOrmUnitOfWork` | `run` over `em.transactional`, savepoints for nested runs, `afterCommit` | `src/mikro-orm/mikro-orm-unit-of-work.ts`, `src/shared/scoped-unit-of-work.ts` (shared with `/typeorm`) |
| `MikroOrmWriteRepository` | Saves and deletes aggregates with a version check, and publishes their events after the commit | `src/mikro-orm/mikro-orm-write-repository.ts`, `src/shared/write-aggregate.ts` (shared with `/typeorm`) |
| `MikroOrmReadRepository` | Finds views by id or `Criteria` | `src/mikro-orm/mikro-orm-read-repository.ts`, `src/mikro-orm/criteria-to-query.ts` |
| `MikroOrmOutbox` | Stores integration events and leases them to relays | `src/mikro-orm/mikro-orm-outbox.ts`, `src/shared/sql-outbox.ts` (shared with `/typeorm`) |
| `MikroOrmInbox` | Claims, completes and releases message ids, and deletes the old processed ones | `src/mikro-orm/mikro-orm-inbox.ts`, `src/shared/sql-inbox.ts` (shared with `/typeorm`) |
| `MikroOrmEventStore` | Appends events to streams with a version check, and reads one stream or all of them | `src/mikro-orm/mikro-orm-event-store.ts`, `src/shared/sql-event-store.ts` (shared with `/typeorm`) |
| `MikroOrmDeadLetterQueue` | Keeps the events that were given up, with their last error | `src/mikro-orm/mikro-orm-dead-letter-queue.ts`, `src/shared/sql-dead-letter-queue.ts` (shared with `/typeorm`) |
| `MikroOrmHealthIndicator` | Runs `select 1` for the readiness of [health](../health/README.md), when the `health` option is on | `src/mikro-orm/mikro-orm.health-indicator.ts`, `src/shared/sql-health-indicator.ts` (shared with `/typeorm`) |
| `OutboxMessageEntity`, `InboxMessageEntity`, `StoredEventEntity`, `DeadLetterMessageEntity` | The four tables, for the migrations of the application | `src/mikro-orm/outbox-message.entity.ts`, `src/mikro-orm/inbox-message.entity.ts`, `src/mikro-orm/stored-event.entity.ts`, `src/mikro-orm/dead-letter-message.entity.ts` |
| `runMigrations` | Applies the pending migrations of the application, and always closes the connection | `src/mikro-orm/run-migrations.ts` |
| `EntityNamingStrategy` | Takes the table from the name of the entity, without its `Entity` suffix | `src/mikro-orm/entity-naming-strategy.ts` |

## Design notes

- **The application configures MikroORM.** The module only injects `MikroORM`. `runMigrations` starts its own, with the options of the application.
- **Migrations run in their own process**, before the application starts. The kit does not import `@mikro-orm/migrations`: the application registers its `Migrator`.
- **One connection per caller.** Every operation joins the running transaction, or commits on its own. A second connection would hang when the pool is full.
- **Repositories see the database.** Each operation flushes what the application changed, then works in a clean fork.
- **A nested run must be awaited.** A second one at the same time is rejected, because both would share a connection.
- **Outbox, inbox, event store and dead letter queue are SQL.** The table name is quoted with the schema of MikroORM, or left to the `search_path` when it has none. Column names are fixed in the entities. Their SQL is in `src/shared`, over `ISqlSession` (`src/mikro-orm/mikro-orm-session.ts`).
- **Appends to the event store run one at a time**, so positions are committed in order and a reader that resumes skips nothing.
- **Leases use the clock of the database**, which every instance shares.
- **Recording a dead letter does not fail for the shape of its error**, or the message would be delivered again for ever. What JSON cannot hold is stored as text.
- **JSON columns are `json`, not `jsonb`**, which rejects the character U+0000 and reorders keys.

## Depends on / used by

- Uses: ddd-kit (`application`, `domain`, `infrastructure`), `@mikro-orm/core`, `@mikro-orm/postgresql`, `@nestjs/common` and PostgreSQL. It loads neither pino, `@mikro-orm/nestjs` nor `@mikro-orm/migrations` (`src/cqrs/imports.spec.ts`).
- Used by: the application. Its middlewares plug into [cqrs](../cqrs/README.md), and [messaging](../messaging/README.md) takes its port tokens.

## See also

[Flows](flows.md) · [Errors](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
