---
title: "ADR-0019: Messaging uses BullMQ"
owner: JSisques
sources:
  - src/messaging/**
verified: ede4b8b
status: current
---

# ADR-0019: Messaging uses BullMQ

- **Status:** Accepted
- **Date:** 2026-12-24

## Decision

| What | Decision |
|---|---|
| Broker | BullMQ on Redis, with `bullmq` and `ioredis` as optional peers |
| Subscribers | One queue for each. The publisher sends every event to all of them |
| Job | The envelope of the event as JSON. Its payload is checked in the pipeline, so an invalid one becomes a dead letter |
| Duplicates | The inbox drops them. Jobs have no `jobId` |
| Redelivery | Without a practical limit, 5 seconds apart, when `deliver` rejects |
| Dead letters | The `IDeadLetterQueue` of ddd-kit, in PostgreSQL with `/mikro-orm`, and not the failed jobs of BullMQ |

## Context

The kit that this one replaces used Kafka. The applications of the owner need to send events between a few services, and Redis is much lighter to run than Kafka. BullMQ gives a queue with redelivery over it.

A queue of BullMQ gives each job to one consumer, so several subscribers need a queue each. BullMQ ignores a job whose `jobId` it still keeps, which would drop a replay.

## Consequences

- Adding a subscriber changes the configuration of the publisher.
- Order is not guaranteed with several workers.
- The application runs Redis with `maxmemory-policy noeviction`.
- BullMQ 6 takes `ioredis` as a peer, so the application installs both.
- The module takes the options of the connection, not a client, because it closes its connections when Redis is down. Redis Cluster, which needs a client, is not supported.
