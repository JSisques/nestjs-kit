---
title: "ADR-0012: The outbox and the inbox share the transaction of the data"
owner: JSisques
sources:
  - src/mikro-orm/mikro-orm-write-repository.ts
  - src/shared/sql-outbox.ts
  - src/shared/sql-inbox.ts
verified: c285564
status: current
---

# ADR-0012: The outbox and the inbox share the transaction of the data

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

The repositories check the version in the `WHERE` of an update that also takes the row lock, and lock a new id before they insert it. The outbox delivers in the order of the appends, given by a sequence. The inbox joins the running transaction. The entities of both belong to the migrations of the application.

## Context

A conflict must surface at `save`, not at the commit. A new aggregate has no row to lock, and a failed insert aborts the PostgreSQL transaction, so the lock is an advisory lock on the id.

Ordering by commit would need every command to wait for the others. A claim outside the transaction of the data needs a second connection, which hangs when the pool is full, and it stays held after a rollback.

## Consequences

- Entries of different aggregates can be delivered in another order than their commits. Within one aggregate the order holds when the command appends after it saves and one relay runs at a time.
- Claim, handle and complete in one run handle a message once. A duplicate holds a connection while it waits.
- The kit ships no migrations and schedules no cleanup. Processed inbox rows stay until the application calls `prune`.
