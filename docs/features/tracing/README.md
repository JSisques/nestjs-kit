---
title: Tracing
owner: JSisques
sources:
  - src/tracing/**
  - src/shared/tracing.ts
  - src/shared/sql-outbox.ts
  - src/cqrs/cqrs.module.ts
  - src/messaging/messaging.module.ts
  - src/logging/create-pino.ts
verified: 133a561
status: current
---

# Tracing

`TracingModule` adds the handlers of the buses and of the messaging to the OpenTelemetry traces of the application, and the ids of the trace to the logs ([ADR-0016](../../decisions/0016-traces-cover-only-what-the-kit-knows.md)). For usage, see [`/tracing` in the README](../../../README.md#tracing).

## Components (C4 level 3)

```mermaid
flowchart LR
    sdk["OpenTelemetry SDK<br/>of the application"]
    subgraph kit["nestjs-kit"]
        module["TracingModule<br/>/tracing"]
        remover["PrivateDataRemover<br/>/tracing"]
        shared["src/shared/tracing.ts"]
        cqrs["/cqrs"]
        messaging["/messaging"]
        outbox["Outbox of /mikro-orm<br/>and /typeorm"]
        logging["/logging"]
    end
    module -->|"Installs itself in"| shared
    module -->|"Creates spans through @opentelemetry/api in"| sdk
    sdk -->|"Passes each span that ends to"| remover
    cqrs -->|"Runs each handler in a span of"| shared
    messaging -->|"Continues the trace of the event with"| shared
    outbox -->|"Takes the context of the trace from"| shared
    logging -->|"Takes the ids of the trace from"| shared
```

| Component | Responsibility | Code |
|---|---|---|
| `TracingModule` | Installs the tracing of the process | `src/tracing/tracing.module.ts` |
| Tracing over OpenTelemetry | Creates the spans, writes and reads the context of the trace, and gives its ids | `src/tracing/open-telemetry-tracing.ts` |
| `PrivateDataRemover` | Span processor that the application adds to its SDK. Removes the private data of the spans of the public instrumentations | `src/tracing/private-data-remover.ts` |
| `src/shared/tracing.ts` | What the other modules call. Without `TracingModule` it only runs what it is given | `src/shared/tracing.ts` |

## Flow of an event

```mermaid
sequenceDiagram
    autonumber
    participant C as Command handler
    participant O as Outbox
    participant R as Relay
    participant Q as Redis
    participant H as Integration event handler
    Note over C: Span of the command
    C->>O: append(event)
    O->>O: Store the event with its traceContext
    R->>O: Claim the entry
    R->>Q: Add the event, as it is stored
    Q->>H: Deliver
    Note over H: Span of the same trace,<br/>child of the command
    opt it fails
        Note over H: The span is an error
        Q->>H: Next attempt, in another span of the same trace
    end
```

## Design notes

- **The span of a command or query is a middleware of the bus**, added before any other. So it includes the unit of work with its commit, and the entry of the observability has the ids. `CqrsModule` knows which handler takes each message, and names the span as its class. A message without a decorated handler gives its own name.
- **The handlers of domain events are wrapped one by one**, because a middleware of the event bus sees the whole batch.
- **`traceContext` is what the global propagator writes**, so it follows the format that the application chose, W3C by default. A context that cannot be read is ignored: the event is delivered, and its span starts a trace, or goes on in the active one.
- **The span of a gRPC call is of the public instrumentation.** It wraps the handlers when NestJS registers them, inside the context of the kit, so the spans of the buses hang from it. `src/tracing/tracing.grpc.spec.ts` proves it. In an ES module application it needs the loader hook.
- **The relay has no span.** It runs apart from the request, and the wait in the outbox is the gap between the command and the consumer.
- **A span has no data of the application**: only the name of the handler and, if it failed, `error.type`. This is about the spans of the kit.
- **The private data of the other spans is removed in `onEnding`**, which runs before the `onEnd` of any processor. The hooks of the instrumentations are not enough: that of `pg` writes the message of PostgreSQL after them. `src/tracing/tracing.mikro-orm.spec.ts` proves that no value reaches the exporter with `/mikro-orm`.
- **`PrivateDataRemover` declares the part of the span that it uses**, so `/tracing` still needs only `@opentelemetry/api`.

## Depends on / used by

- Uses: `@opentelemetry/api` (optional peer).
- Used by: [cqrs](../cqrs/README.md), [messaging](../messaging/README.md), [logging](../logging/README.md) and the outbox of [mikro-orm](../mikro-orm/README.md) and [typeorm](../typeorm/README.md), all through `src/shared/tracing.ts`, without importing this module. `src/cqrs/imports.spec.ts` proves that they do not load OpenTelemetry.

## See also

[Threat model](../../security/threat-model.md)
