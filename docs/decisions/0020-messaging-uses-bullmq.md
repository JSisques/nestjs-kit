---
title: "ADR-0020: Messaging uses BullMQ"
owner: JSisques
sources:
  - src/messaging/**
verified: 36928d7
status: current
---

# ADR-0020: Messaging uses BullMQ

- **Status:** Accepted
- **Date:** 2026-12-24

## Decision

| What | Decision |
|---|---|
| Technology | The application chooses it with `backend`, and the kit has it ready. The first is `redis`, BullMQ on Redis, and its libraries are optional peers that load only when it is chosen |
| Subscribers | One queue for each. The publisher sends every event to all of them |
| Job | The envelope of the event as JSON. Its payload is checked in the pipeline, so an invalid one becomes a dead letter |
| Duplicates | The inbox drops them. Jobs have no `jobId` |
| Redelivery | Without a practical limit, 5 seconds apart, when `deliver` rejects |
| Dead letters | The `IDeadLetterQueue` of ddd-kit, in PostgreSQL with `/mikro-orm`, and not the failed jobs of BullMQ |

## Context

The kit that this one replaces used Kafka. The applications of the owner need to send events between a few services, and Redis is much lighter to run than Kafka. BullMQ gives a queue with redelivery over it.

Until [#107](https://github.com/JSisques/nestjs-kit/issues/107) the only option was `connection`, that of Redis, and importing the module loaded BullMQ. `/jobs` chose its technology with `backend` first ([ADR-0025](0025-jobs-fail-fast-and-start-in-the-background.md)), and this module does the same. `connection` was removed at once and not deprecated, because the kit is before 1.0 and the change is one line. A subpath for each technology would break the import, and put in the code what is configuration.

A queue of BullMQ gives each job to one consumer, so several subscribers need a queue each. BullMQ ignores a job whose `jobId` it still keeps, which would drop a replay.

## Consequences

- To change the technology, the applications that share the queues change `backend`. Their handlers stay the same.
- `IMessagingBackend` is the seam: it talks about events and not about BullMQ. The relay, the pipeline, the inbox and the dead letters stay outside of it. It is internal until a second one proves it, and apart from the one of `/jobs`: a job goes to one worker, and an event to every subscriber.
- A backend whose library is missing fails when the application starts, not when it is compiled.
- Adding a subscriber changes the configuration of the publisher.
- Order is not guaranteed with several workers.
- The application runs Redis with `maxmemory-policy noeviction`.
- BullMQ 6 takes `ioredis` as a peer, so the application installs both.
- The module takes the options of the connection, not a client, because it closes its connections when Redis is down. Redis Cluster, which needs a client, is not supported.
