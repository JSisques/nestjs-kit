---
title: Jobs
owner: JSisques
sources:
  - src/jobs/**
  - src/shared/assert-singleton.ts
  - src/shared/find-provider.ts
verified: c55a88c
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
        backend["IJobsBackend:<br/>RedisJobsBackend,<br/>PostgresJobsBackend<br/>or one of the application"]
    end
    store[("Redis or PostgreSQL")]
    callers -->|"Publish through"| publisher
    publisher -->|"Publishes, or fails, through"| backend
    runner -->|"Gives the jobs to, and stops"| backend
    backend -->|"Gives each delivery to"| runner
    runner -->|"Calls"| handlers
    health -->|"Asks"| indicators
    indicators -->|"Check and read the dates through"| backend
    backend -->|"Queues, schedules and dates, with BullMQ, in"| store
```

| Component | Responsibility | Code |
|---|---|---|
| `JobsModule` | Global module; checks the options, loads the chosen backend and wires the rest | `src/jobs/jobs.module.ts` |
| `IJobsBackend` | What a technology has to do: publish, run, schedule, keep the dates and close. Public, so an application can write one | `src/jobs/backend.ts` |
| `RedisJobsBackend`, `PostgresJobsBackend` | Do it with BullMQ on each: publish, keep the dates and open the connections | `src/jobs/bullmq/redis-backend.ts`, `src/jobs/bullmq/postgres-backend.ts` |
| `JobWorkers` | What both share: starts the jobs, runs them and shuts them down | `src/jobs/bullmq/workers.ts` |
| `openRedis`, `openPostgres` | Open a connection and log each outage once | `src/jobs/bullmq/redis.ts`, `src/jobs/bullmq/postgres.ts` |
| `withoutCommand` | Keeps commands and data out of the errors | `src/jobs/bullmq/without-command.ts` |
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
    participant Q as Backend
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
- **The library of a backend is imported when it is chosen**, inside the provider. `src/jobs/imports.spec.ts` proves that `/jobs` loads without BullMQ and ioredis, and `postgres` without ioredis.
- **One suite tests both backends**: `redis.spec.ts` and `postgres.spec.ts` choose their technology, hide the library of the other one and load `jobs.suite.fixture.ts`. `own-backend.spec.ts` has one in memory, written with the public types.

### Of both backends of the kit

- **What does not need the server stops the start**, such as a pattern. The rest happens in the background, after `onApplicationBootstrap`.
- **The global concurrency of a scheduled queue is 1**, stored in the backend, so no replica overlaps a run.
- **`SchedulesHealthIndicator` is null when nothing is watched**, so `/health` does not find it. It is created before the init hooks, which is why a watched handler cannot come from `useFactory`.
- **The shutdown waits for the handlers apart from BullMQ**, whose `close` also waits for the server. It runs in `onModuleDestroy`, before the database closes. Its connection closes later, on application shutdown, because the jobs and the requests that are ending may still publish.

### Of `RedisJobsBackend`

- **There are two connections.** The one of the publisher and the health checks has no offline queue and a limit of 2 seconds. The one of the workers waits for Redis for as long as it takes, and only opens when there are handlers. BullMQ adds one more for each worker, to wait for jobs.
- **No queue and no worker is created without a connection.** BullMQ may leave one that is created during an outage without working for ever. A queue whose publication fails is thrown away, and a start that fails is repeated after a second.
- **The date of the last good run is sent before BullMQ completes the job**, through the same connection. So Redis never has the completion without the date.
- **It is the hash `<prefix>:schedules`**, with the fields `<queue>:since` and `<queue>:finished`, in milliseconds. The keys of BullMQ have one more part, so they never collide. It is written for every schedule, so the dates are current when `maxSilenceMs` is added.

### Of `PostgresJobsBackend`

- **The `prefix` is the schema**, in the `search_path` of each connection. BullMQ ignores its own prefix here.
- **Publishing has a pool for each schema**, and each job another one with its own `LISTEN` client: BullMQ only recovers that client for the owner of a connection. The limit of a query is 2 seconds to publish and 10 to run.
- **The pool of its own schema opens with the application**, and publishing in it fails at once until it is ready. That of another schema opens with the first publication, so an application that only publishes to others does not need a schema. The first one is tried again in the background only during an outage; without migrations, when a publication or a health check needs it.
- **A connection that failed to be ready is thrown away**, because BullMQ remembers the failure for ever.
- **`pool.query` is wrapped**, and gives `ECONNREFUSED` to every error of a lost connection. It is the only one after which BullMQ tries again: with another, a job that finished well would fail, and a schedule would lose its next run. `isLost` says which ones they are.
- **The errors of the LISTEN client arrive a moment later**, through a private field of BullMQ. Without it, a server that ended the connection as it opened or closed would end the process, and one that ended it with the answer to `LISTEN` would leave the job waiting for up to an hour.
- **A worker asks for jobs every 10 seconds at least**, as with Redis. BullMQ would wait for up to an hour for PostgreSQL to announce one, and an outage can make it miss that.
- **To cut, the sockets are destroyed and new ones refused**, so the queries in progress reject and BullMQ ends by itself. Closing the connection first would leave them waiting for ever.
- **The dates are the fields `kit:since` and `kit:finished` of the table `meta`** of BullMQ, for each queue. The second one is stored in `moveToCompleted`, before the completion, so an outage repeats both.

## Depends on / used by

- Uses: ddd-kit (`application`, `domain`, `infrastructure`), `bullmq`, `ioredis` with `redis` and `pg` with `postgres`, `DiscoveryService` and `ModuleRef` of `@nestjs/core`, `LOGGER` of [logging](../logging/README.md), `@HealthIndicator` of [health](../health/README.md), and Redis or PostgreSQL.
- Used by: the application.

## See also

[Errors](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
