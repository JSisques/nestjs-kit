---
title: MikroORM flows
owner: JSisques
sources:
  - src/mikro-orm/mikro-orm-unit-of-work.ts
  - src/mikro-orm/mikro-orm-write-repository.ts
  - src/mikro-orm/mikro-orm-outbox.ts
  - src/mikro-orm/mikro-orm-inbox.ts
  - src/mikro-orm/mikro-orm-event-store.ts
  - src/shared/scoped-unit-of-work.ts
  - src/shared/write-aggregate.ts
  - src/shared/sql-event-store.ts
  - src/shared/sql-outbox.ts
  - src/shared/sql-inbox.ts
verified: c285564
status: current
---

# Flows

## A command saves an aggregate and appends an event

```mermaid
sequenceDiagram
    autonumber
    participant H as Command handler
    participant R as MikroOrmWriteRepository
    participant O as MikroOrmOutbox
    participant D as PostgreSQL
    participant E as EventBus
    Note over H,D: UNIT_OF_WORK_MIDDLEWARE opens the transaction
    H->>R: save(aggregate)
    R->>D: Lock the row by id and version
    alt stale version
        R-->>H: VersionConflictException
    else current
        R->>D: Write the aggregate and its children
    end
    H->>O: append(event)
    O->>D: Insert the entry
    Note over H,D: COMMIT, or ROLLBACK of everything
    R->>E: Publish the domain events, after the commit
```

A new aggregate has no row, so the repository takes an advisory lock on its id and checks that nothing is stored.

## A relay delivers the outbox

```mermaid
sequenceDiagram
    autonumber
    participant R as OutboxRelay of ddd-kit
    participant O as MikroOrmOutbox
    participant D as PostgreSQL
    participant P as Publisher
    R->>O: claimPending
    O->>D: One statement, FOR UPDATE SKIP LOCKED
    O-->>R: Entries in append order, leased
    loop each entry
        R->>P: publish
        R->>O: markSent
        O->>D: Delete the entry
    end
```

If the relay dies, its entries can be claimed again when the lease ends. `release` frees them sooner.

## A message is handled once

```mermaid
flowchart TB
    start["claim(id), one upsert"] --> state{"What holds the id?"}
    state -->|"Nothing, or an expired claim"| claimed["claimed, with a new token"]
    state -->|"A live claim"| busy["in-progress"]
    state -->|"Already completed"| done["processed, with its value"]
    claimed --> work["Handle the message"]
    work -->|"Succeeds"| complete["complete(id, token, value)"]
    work -->|"Fails"| release["release(id, token) or rollback"]
```

- Inside one run, a parallel claim waits for that run to end. It then gets `processed`, or `claimed` when the run failed.
- Outside a run, a parallel claim gets `in-progress`.
- `complete` and `release` do nothing with a token that another claim replaced. A late `complete` works if nobody claimed again.
- A processed message stays until the application calls `prune` with a later date. If it arrives after that, it is claimed and handled again.

## Two commands append events

```mermaid
sequenceDiagram
    autonumber
    participant A as Command A
    participant B as Command B
    participant D as PostgreSQL
    participant R as Reader
    A->>D: append: lock, check the version, insert at position 5
    B->>D: append: wait for the lock
    R->>D: readAll(4)
    D-->>R: Nothing yet
    A->>D: COMMIT, which frees the lock
    alt B expects a version that A has passed
        D-->>B: VersionConflictException
    else another stream, or the current version
        B->>D: Insert at position 6, and COMMIT
    end
    R->>D: readAll(4)
    D-->>R: Positions 5 and 6
```

Without the lock, position 6 could be committed and read before 5, and the reader would never see 5.
