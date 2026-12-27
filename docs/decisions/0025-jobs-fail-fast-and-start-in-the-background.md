---
title: "ADR-0025: Jobs fail fast when published, and start in the background"
owner: JSisques
sources:
  - src/jobs/**
verified: 5357739
status: current
---

# ADR-0025: Jobs fail fast when published, and start in the background

- **Status:** Accepted
- **Date:** 2026-12-27

## Decision

| What | Decision |
|---|---|
| Module | `/jobs`, apart from `/messaging`, on the ports of ddd-kit and the same optional peers, `bullmq` and `ioredis` |
| Publishing | Fails at once without a connection, and after 2 seconds without an answer. It never waits for Redis to be back |
| Start | The application listens without waiting for Redis. Only what can be checked without it stops the start |
| Id | A UUID: the one of the job, or a version 5 one of the queue and the id of BullMQ |
| Schedules | Job schedulers of BullMQ, with the global concurrency of the queue at 1 |
| A silent schedule | An indicator of readiness, opt-in for each schedule, over a date in Redis |
| Shutdown | No limit for the running jobs, and one for Redis |

## Context

A job is an order for one worker, and the one who asks has to know if it could not be asked for. An integration event is a fact for every subscriber, and must not be lost. They share BullMQ but not the meaning, so they are two modules.

The code comes from an application that wrote it by hand. By default, BullMQ waits for Redis when it adds a job, when it starts and when it closes, so an outage hangs requests, starts and deployments.

`@nestjs/bullmq` solves none of this. `@nestjs/schedule` runs in every replica, without retries.

## Consequences

- An application needs up to two connections, and one more for each queue that it runs.
- A caller has to handle `JobNotPublishedException`, or let it be a 503.
- A job can be published although the caller got an error, so it tries again with the same id.
- A schedule that is removed from the code stays in Redis until someone removes it.
- `maxSilenceMs` can keep an instance out of service, or stop a deployment, because of a failing task. That is why it is opt-in.
