---
title: Jobs
owner: JSisques
sources:
  - src/jobs/**
  - src/shared/assert-singleton.ts
  - src/shared/find-provider.ts
verified: 5357739
status: current
---

# Jobs

`/jobs` has what the handlers and the callers use, and `/jobs/bullmq` what runs the jobs. `JobsModule` implements the ports of jobs of ddd-kit over BullMQ: it runs the handlers of the application, on request or on a schedule, and publishes jobs ([ADR-0025](../../decisions/0025-jobs-fail-fast-and-start-in-the-background.md)). For usage and options, see [`/jobs` in the README](../../../README.md#jobs).

## Components (C4 level 3)

```mermaid
flowchart LR
    handlers["Job handlers<br/>of the application"]
    callers["Code that asks<br/>for a job"]
    subgraph kit["/jobs/bullmq"]
        publisher["JobPublisher<br/>(JOB_PUBLISHER)"]
        runner["JobRunner"]
        workers["One worker of BullMQ<br/>for each queue"]
        indicators["JobsHealthIndicator and<br/>SchedulesHealthIndicator"]
    end
    redis[("Redis")]
    health["/health"]
    callers -->|"Publish through"| publisher
    publisher -->|"Adds jobs, or fails, through the connection that never waits, to"| redis
    runner -->|"Stores the schedules in"| redis
    runner -->|"Starts and closes"| workers
    workers -->|"Take jobs, through the connection that waits, from"| redis
    workers -->|"Call"| handlers
    health -->|"Asks"| indicators
    indicators -->|"Ping and read the last good runs from"| redis
```

| Component | Responsibility | Code |
|---|---|---|
| `JobsModule` | Global module; checks the options and wires the rest | `src/jobs/bullmq/jobs.module.ts` |
| `@QueueJob` | Marks a handler, without knowing what runs it | `src/jobs/queue-job.decorator.ts` |
| `JOB_PUBLISHER`, `IQueueJobPublisher` | The token and the type of the publisher | `src/jobs/tokens.ts`, `src/jobs/queue-job-publisher.ts` |
| `assertQueueJob` | Checks what can be checked without Redis | `src/jobs/bullmq/assert-queue-job.ts` |
| `JobRunner` | Finds the handlers, stores the schedules, runs the workers and closes them | `src/jobs/bullmq/job-runner.ts` |
| `JobPublisher` | Adds a job to the queue of any application, or fails in time | `src/jobs/bullmq/job-publisher.ts` |
| `jobUuid` | The same UUID for every delivery of a job | `src/jobs/bullmq/job-uuid.ts` |
| `openRedis`, `withoutCommand` | Open a connection, log each outage once and keep commands out of the errors | `src/jobs/bullmq/redis.ts` |
| `JobsHealthIndicator` | Fails without Redis. The application lists it | `src/jobs/bullmq/jobs.health-indicator.ts` |
| `SchedulesHealthIndicator` | Fails when a watched schedule has not finished well for too long | `src/jobs/bullmq/schedules.health-indicator.ts` |

## Flow of a run

```mermaid
sequenceDiagram
    autonumber
    participant Q as Redis
    participant W as Worker
    participant H as Handler
    Q->>W: Job
    W->>W: Calculate its UUID and open the context
    alt the data does not match the schema
        W->>Q: Failed, without retries
    else
        W->>H: run({ id, data })
        alt it throws
            H-->>W: Error
            W->>Q: Delayed to try again, or failed without attempts left
        else
            H-->>W: Done
            opt schedule
                W->>Q: Date of the last good run
            end
            W->>Q: Completed
        end
    end
```

## Design notes

- **`/jobs` imports no library of queues**, as `imports.spec.ts` proves. Another technology would be a sibling of `/jobs/bullmq`, with the same decorator and token.
- **There are two connections.** The one of the publisher and the health checks has no offline queue and a limit of 2 seconds. The one of the workers waits for Redis for as long as it takes, and only opens when there are handlers. BullMQ adds one more for each worker, to wait for jobs.
- **No queue and no worker is created without a connection.** BullMQ may leave one that is created during an outage without working for ever. A queue whose publication fails is thrown away, and a start that fails is repeated after a second.
- **What does not need Redis stops the start**, such as a pattern. The rest happens in the background, after `onApplicationBootstrap`.
- **The global concurrency of a scheduled queue is 1**, stored in Redis, so no replica overlaps a run.
- **The date of the last good run is sent before BullMQ completes the job**, through the same connection. So Redis never has the completion without the date.
- **It is the hash `<prefix>:schedules`**, with the fields `<queue>:since` and `<queue>:finished`, in milliseconds. The keys of BullMQ have one more part, so they never collide. It is written for every schedule, so the dates are current when `maxSilenceMs` is added.
- **`SchedulesHealthIndicator` is null when nothing is watched**, so `/health` does not find it. It is created before the init hooks, which is why a watched handler cannot come from `useFactory`.
- **The shutdown waits for the handlers apart from BullMQ**, whose `close` also waits for Redis. It runs in `onModuleDestroy`, before the database closes. Its connection closes later, on application shutdown, because the jobs and the requests that are ending may still publish.

## Depends on / used by

- Uses: `/jobs`, only ddd-kit and NestJS. `/jobs/bullmq`, ddd-kit (`application`, `domain`, `infrastructure`), `bullmq`, `ioredis`, `DiscoveryService` and `ModuleRef` of `@nestjs/core`, `LOGGER` of [logging](../logging/README.md), `@HealthIndicator` of [health](../health/README.md) and Redis.
- Used by: the application.

## See also

[Errors](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
