---
title: Messaging
owner: JSisques
sources:
  - src/messaging/**
  - src/shared/assert-singleton.ts
  - src/shared/find-provider.ts
  - src/shared/messaging-tokens.ts
  - src/shared/tracing.ts
verified: 36928d7
status: current
---

# Messaging

`MessagingModule` runs the `OutboxRelay` and the `MessageConsumerPipeline` of ddd-kit while the application runs, with the backend that the application chooses: BullMQ on Redis ([ADR-0020](../../decisions/0020-messaging-uses-bullmq.md)). For usage and options, see [`/messaging` in the README](../../../README.md#messaging).

## Components (C4 level 3)

```mermaid
flowchart LR
    handlers["Integration event handlers<br/>of the application"]
    ports["OUTBOX, INBOX and<br/>DEAD_LETTER_QUEUE"]
    subgraph kit["/messaging"]
        module["MessagingModule"]
        relay["OutboxRelay and publisher"]
        backend["RedisMessagingBackend<br/>(IMessagingBackend)"]
        pipeline["IntegrationEventConsumer<br/>(MESSAGE_CONSUMER)"]
    end
    redis[("Redis")]
    module -->|"Runs"| relay
    module -->|"Opens, consumes and closes"| backend
    relay -->|"Claims entries through"| ports
    relay -->|"Sends events with"| backend
    backend -->|"Adds and takes jobs, with BullMQ, in"| redis
    backend -->|"Delivers through the module to"| pipeline
    pipeline -->|"Claims ids and records dead letters through"| ports
    pipeline -->|"Calls"| handlers
```

| Component | Responsibility | Code |
|---|---|---|
| `IntegrationEventConsumer` | The pipeline of ddd-kit, which also rejects an event without a handler, so a replay in the wrong application does not lose it | `src/messaging/integration-event-consumer.ts` |
| `MessagingModule` | Global module; checks the options, registers the handlers, runs the relay, handles what the backend delivers, and closes both | `src/messaging/messaging.module.ts` |
| `IMessagingBackend` | The seam: opens the queues to send events, consumes one, and closes | `src/messaging/backend.ts` |
| `RedisMessagingBackend` | Does it with BullMQ on Redis | `src/messaging/bullmq/redis-backend.ts` |
| `@IntegrationEventHandler` | Marks a handler with its contracts | `src/messaging/integration-event-handler.decorator.ts` |
| `toEvent` | Rebuilds the event of a job, or rejects a broken envelope | `src/messaging/to-event.ts` |
| `watch` | Logs the errors of a queue or a worker and keeps its client | `src/messaging/bullmq/watch.ts` |

## Flow of an event

```mermaid
sequenceDiagram
    autonumber
    participant R as Relay
    participant Q as Redis
    participant W as Worker
    participant P as IntegrationEventConsumer
    participant H as Handler
    R->>Q: Add the event to every subscriber queue
    R->>R: Mark the entry sent
    Q->>W: Job
    alt broken envelope
        W->>Q: Failed job
    else no handler for the name
        W->>Q: Completed
    else
        W->>P: deliver(event)
        P->>H: The event, with its payload checked
        alt handled, duplicate or dead lettered
            P-->>W: Resolves
            W->>Q: Completed
        else inbox or dead letter queue failed
            P-->>W: Rejects
            W->>Q: Delayed, to deliver again
        end
    end
```

## Design notes

- **The library of a backend is imported when it is chosen**, inside the provider. `src/messaging/imports.spec.ts` proves that `/messaging` loads without BullMQ and ioredis.
- **The connections and their shutdown are of the backend.** The module stops the relay, closes the backend, and then waits for the relay to free its entries.
- **The raw event goes through the pipeline**, and the handler checks and parses the payload. So a dead letter keeps what arrived, and can be replayed once the contract or the handler is fixed.
- **The handler runs in a span** that continues the trace of `traceContext`, when [tracing](../tracing/README.md) is imported. That field stays in the raw event, so a dead letter keeps it and its replay continues the trace, but the handler does not get it.
- **Events without a handler skip the pipeline**, so they do not fill the inbox.
- **The relay never runs twice at once.** It waits for a pass to end, then `intervalMs`.
- **It closes in `onModuleDestroy`**, before the database closes on application shutdown. The relay takes no new entry, also in the middle of a long backlog, and the worker waits for its running jobs.
- **The worker starts once it has both of its connections.** BullMQ would take the first job with the main one alone, and a close before the blocking one is ready would leave that job active.
- **The shutdown does not wait for Redis.** BullMQ and ioredis keep a command until Redis is back, and `close` of a worker waits for it. So without a connection the module waits only for the handlers and then disconnects. A queue that never connected is closed first, which rejects its publication.
- **The close ends the wait of the worker for new jobs.** With the blocking connection lost and the main one open, ioredis may never settle it, and `close` of BullMQ would wait for it. The running jobs still finish and are recorded, also one that Redis was already giving to the worker. The same holds when that connection is in the middle of a TLS handshake: BullMQ takes the error of its disconnection as a reason not to wait for the jobs, so the module disconnects it again and waits for its end.
- **An outage is logged once** per queue and worker, because ioredis emits an error on every attempt to reconnect.

## Depends on / used by

- Uses: ddd-kit (`application`, `infrastructure`), `bullmq` with `redis`, `DiscoveryService` and `ModuleRef` of `@nestjs/core`, `LOGGER` of [logging](../logging/README.md), the port tokens of `src/shared`, which [mikro-orm](../mikro-orm/README.md) and [typeorm](../typeorm/README.md) provide, without loading either ORM, and Redis.
- Used by: the application.

## See also

[Errors](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
