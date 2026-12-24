---
title: "ADR-0015: The appends to the event store run one at a time"
owner: JSisques
sources:
  - src/mikro-orm/mikro-orm-event-store.ts
  - src/typeorm/typeorm-event-store.ts
  - src/shared/sql-event-store.ts
verified: c285564
status: current
---

# ADR-0015: The appends to the event store run one at a time

- **Status:** Accepted
- **Date:** 2026-12-24

## Decision

The event store of each ORM, `MikroOrmEventStore` and `TypeOrmEventStore`, takes an advisory lock on its table before an append gets its position, and holds it until the transaction ends. The application declares, by `EVENT_NAME`, the function that builds each event again. The table belongs to the migrations of the application, like those of the outbox and the inbox.

## Context

A sequence gives positions in the order in which they are asked for, not in the order of the commits. A reader that saw position 6 and resumes after it would never see position 5 if its transaction commits later. A projection would then miss an event for good.

Alternatives considered:

- **Hide from readers the rows of transactions newer than the oldest one running.** The order of the transaction ids is not that of the positions, so a reader that keeps only a position, as the port asks, could still skip one.
- **Let the reader wait for the gaps.** A rolled back append leaves a gap forever, and the reader cannot tell it from a late commit.

The outbox needs none of this: its entries are deleted when they are sent, so its relay does not resume from a position ([ADR-0012](0012-the-outbox-and-inbox-share-the-transaction.md)).

What JSON gives back is not an instance of the class of the event, and only the application knows how to build one.

## Consequences

- An append waits for every unit of work that has already appended, on any stream. A long command that appends early holds back the others: keep it short, and append last.
- Two units of work that append and change the same row in opposite orders can deadlock. PostgreSQL then rejects one of them.
- Readers never wait.
- Rows inserted without the event store do not take the lock, and lose the guarantee.
- An event that is not declared cannot be stored. One that is stored must stay declared.
