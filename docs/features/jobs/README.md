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

`JobsModule` implements the ports of jobs of ddd-kit: it runs the handlers of the application, on request or on a schedule, and publishes jobs, with the backend that the application chooses ([ADR-0025](../../decisions/0025-jobs-fail-fast-and-start-in-the-background.md)). For usage and options, see [`/jobs` in the README](../../../README.md#jobs).

## Components (C4 level 3)

```mermaid
flowchart LR
    handlers["Job handlers<br/>of the application"]
    callers["Code that asks<br/>for a job"]
    health["/health"]
    subgraph kit["/jobs"]
        publisher["JobPublisher<br/>(JOB_PUBLISHER)"]
        runner["JobRunner"]
        indicators["JobsHealthIndicator and<br/>SchedulesHealthIndicator"]
        backend["IJobsBackend:<br/>RedisJobsBackend"]
    end
    redis[("Redis")]
    callers -->|"Publish through"| publisher
    publisher -->|"Publishes, or fails, through"| backend
    runner -->|"Gives the jobs to, and stops"| backend
    backend -->|"Gives each delivery to"| runner
    runner -->|"Calls"| handlers
    health -->|"Asks"| indicators
    indicators -->|"Check and read the dates through"| backend
    backend -->|"Queues, schedules and dates, with BullMQ, in"| redis
```

| Component | Responsibility | Code |
|---|---|---|
| `JobsModule` | Global module; checks the options, loads the chosen backend and wires the rest | `src/jobs/jobs.module.ts` |
| `IJobsBackend` | What a technology has to do: publish, run, schedule, keep the dates and close. Internal | `src/jobs/backend.ts` |
| `RedisJobsBackend` | Does it with BullMQ on Redis | `src/jobs/bullmq/redis-backend.ts` |
| `openRedis`, `withoutCommand` | Open a connection, log each outage once and keep commands out of the errors | `src/jobs/bullmq/redis.ts` |
| `@QueueJob` | Marks a handler | `src/jobs/queue-job.decorator.ts` |
| `JobRunner` | Finds and checks the handlers, and gives each run its id, context, data and logs | `src/jobs/job-runner.ts` |
| `JobPublisher` | Fills the prefix and the retries, and turns a failure into `JobNotPublishedException` | `src/jobs/job-publisher.ts` |
| `jobUuid` | The same UUID for every delivery of a job | `src/jobs/job-uuid.ts` |
| `JobsHealthIndicator` | Fails without the backend. The application lists it | `src/jobs/jobs.health-indicator.ts` |
| `SchedulesHealthIndicator` | Fails when a watched schedule has not finished well for too long | `src/jobs/schedules.health-indicator.ts` |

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

- **Everything that a backend does not need to know is outside of it**: the id, the context, the schema, the logs and the health. A backend only says that it must not retry an `InvalidJobDataException`.
- **The library of a backend is imported when it is chosen**, inside the provider. `src/jobs/imports.spec.ts` proves that `/jobs` loads without BullMQ and ioredis.

The rest is about `RedisJobsBackend`, but for the shutdown and the indicators:

- **There are two connections.** The one of the publisher and the health checks has no offline queue and a limit of 2 seconds. The one of the workers waits for Redis for as long as it takes, and only opens when there are handlers. BullMQ adds one more for each worker, to wait for jobs.
- **No queue and no worker is created without a connection.** BullMQ may leave one that is created during an outage without working for ever. A queue whose publication fails is thrown away, and a start that fails is repeated after a second.
- **What does not need Redis stops the start**, such as a pattern. The rest happens in the background, after `onApplicationBootstrap`.
- **The global concurrency of a scheduled queue is 1**, stored in Redis, so no replica overlaps a run.
- **The date of the last good run is sent before BullMQ completes the job**, through the same connection. So Redis never has the completion without the date.
- **It is the hash `<prefix>:schedules`**, with the fields `<queue>:since` and `<queue>:finished`, in milliseconds. The keys of BullMQ have one more part, so they never collide. It is written for every schedule, so the dates are current when `maxSilenceMs` is added.
- **`SchedulesHealthIndicator` is null when nothing is watched**, so `/health` does not find it. It is created before the init hooks, which is why a watched handler cannot come from `useFactory`.
- **The shutdown waits for the handlers apart from BullMQ**, whose `close` also waits for Redis. It runs in `onModuleDestroy`, before the database closes. Its connection closes later, on application shutdown, because the jobs and the requests that are ending may still publish.

## Depends on / used by

- Uses: ddd-kit (`application`, `domain`, `infrastructure`), `bullmq` and `ioredis` with `redis`, `DiscoveryService` and `ModuleRef` of `@nestjs/core`, `LOGGER` of [logging](../logging/README.md), `@HealthIndicator` of [health](../health/README.md) and Redis.
- Used by: the application.

## See also

[Errors](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
