---
title: "ADR-0025: Jobs fail fast when published, and start in the background"
owner: JSisques
sources:
  - src/jobs/**
verified: c55a88c
status: current
---

# ADR-0025: Jobs fail fast when published, and start in the background

- **Status:** Accepted
- **Date:** 2026-12-27

## Decision

| What | Decision |
|---|---|
| Module | `/jobs`, apart from `/messaging`, on the ports of ddd-kit |
| Technology | The application chooses it with `backend`, and the kit has it ready. They are `redis` and `postgres`, BullMQ on each, and their libraries are optional peers that load only when they are chosen. It can also give one of its own, an `IJobsBackend` |
| PostgreSQL | The backend of BullMQ for it. The `prefix` is the schema, and the application runs the migrations |
| What a backend cannot do | It stops the start. It is never ignored |
| Publishing | Fails at once without a connection, and after 2 seconds without an answer. It never waits for the backend to be back |
| Start | The application listens without waiting for the backend. Only what can be checked without it stops the start |
| Id | A UUID: the one of the job, or a version 5 one of the queue and the id of BullMQ |
| Schedules | Job schedulers of BullMQ, with the global concurrency of the queue at 1 |
| A silent schedule | An indicator of readiness, opt-in for each schedule, over a date in the backend |
| Shutdown | No limit for the running jobs, and one for the backend |

## Context

A job is an order for one worker, and the one who asks has to know if it could not be asked for. An integration event is a fact for every subscriber, and must not be lost. They share BullMQ but not the meaning, so they are two modules.

The code comes from an application that wrote it by hand. By default, BullMQ waits for Redis when it adds a job, when it starts and when it closes, so an outage hangs requests, starts and deployments.

`@nestjs/bullmq` solves none of this. `@nestjs/schedule` runs in every replica, without retries.

A subpath for each technology, as the ORMs have, would put it in the imports. For the jobs nothing else changes with it, so it is configuration, which can even come from the environment.

### PostgreSQL ([#108](https://github.com/JSisques/nestjs-kit/issues/108))

An application with PostgreSQL had to run Redis only for a nightly report. BullMQ 6 can use PostgreSQL, so the retries, the schedules and the global concurrency are the same code. [pg-boss](https://github.com/timgit/pg-boss) was the alternative, with another library whose retries and schedules may not mean the same, and a queue of our own with `SKIP LOCKED` is what both already have.

Three things of that backend needed an answer:

- It ignores the prefix of BullMQ, so two applications in one database would share their queues. A schema for each keeps them apart, and lets one publish to the other. That is why the kit does not take a pool of the application: BullMQ cannot set the schema in it.
- It only takes a refused connection as an outage. After any other cut it would fail a job that finished well, and a schedule would never run again. The kit gives those errors the code that BullMQ expects.
- It waits without a limit for a database that does not answer. The kit limits each query, and cuts the sockets in the shutdown.

## Consequences

- To change the technology, the application changes `backend`. Its handlers and callers stay the same.
- `IJobsBackend` is the seam: it talks about jobs, not about BullMQ, so a backend may use another library. It was internal until PostgreSQL proved it, and is public since then: a change that breaks it breaks the backends of the applications.
- PostgreSQL and the backends of the applications changed it in three places. `assertJob` replaced `isValidSchedule`, so a backend can refuse any job and say why. `start` gets the options of the module, and `scheduleDates` the prefix, because a backend that the application creates has no other way to know them.
- A backend whose library is missing fails when the application starts, not when it is compiled.
- With Redis, an application needs up to two connections, and one more for each queue that it runs. With PostgreSQL, one for each queue and a pool for each, and another pool for each schema that it publishes to.
- With PostgreSQL, a `prefix` has to be a valid name of a schema, so changing from Redis can change it, and the contracts that have it.
- A caller has to handle `JobNotPublishedException`, or let it be a 503.
- A job can be published although the caller got an error, so it tries again with the same id.
- A schedule that is removed from the code stays in the backend until someone removes it.
- `maxSilenceMs` can keep an instance out of service, or stop a deployment, because of a failing task. That is why it is opt-in.
