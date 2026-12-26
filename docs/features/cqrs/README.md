---
title: CQRS
owner: JSisques
sources:
  - src/cqrs/**
  - src/shared/assert-singleton.ts
  - src/shared/find-provider.ts
  - src/shared/tracing.ts
verified: c285564
status: current
---

# CQRS

`CqrsModule` provides the command, query and event buses of ddd-kit, finds their handlers and wraps them in middlewares. It does not use `@nestjs/cqrs` ([ADR-0002](../../decisions/0002-cqrs-uses-the-buses-of-ddd-kit.md)). For usage and options, see [`/cqrs` in the README](../../../README.md#cqrs).

## Components (C4 level 3)

```mermaid
flowchart TB
    subgraph app["Application"]
        caller["Controller or service"]
        handlers["Classes with @CommandHandler,<br/>@QueryHandler or @EventHandler"]
        middlewares["Middlewares of the application"]
    end
    subgraph kit["/cqrs"]
        module["CqrsModule"]
        buses["COMMAND_BUS, QUERY_BUS, EVENT_BUS<br/>(in-memory buses of ddd-kit)"]
        observability["ObservabilityBusMiddleware<br/>of ddd-kit"]
    end
    ports["LOGGER and METRICS"]
    module -->|"Finds with DiscoveryService and registers"| handlers
    module -->|"Adds before those of the application"| observability
    module -->|"Adds inside, in order"| middlewares
    caller -->|"Sends messages to"| buses
    buses -->|"Calls through the middlewares"| handlers
    observability -->|"Records each message in"| ports
```

| Component | Responsibility | Code |
|---|---|---|
| `CqrsModule` | Global module; adds the middlewares and registers the handlers in `onModuleInit` | `src/cqrs/cqrs.module.ts` |
| Decorators | Store the message class as metadata of the handler, and reject at compile time a class that cannot handle it | `src/cqrs/decorators.ts` |
| Tokens | `COMMAND_BUS`, `QUERY_BUS`, `EVENT_BUS`, `METRICS`; `LOGGER` is re-exported | `src/cqrs/tokens.ts`, `src/cqrs/index.ts` |
| `assertSingleton` | Rejects a request-scoped or transient handler, directly or through a dependency | `src/shared/assert-singleton.ts` |
| `findProvider` | Looks up an optional provider in any module, not only in the global ones | `src/shared/find-provider.ts` |

## Design notes

- **Handlers are singletons.** The buses receive an instance once, so they cannot create one per request ([ADR-0008](../../decisions/0008-bus-observability-is-on-by-default-and-handlers-are-singletons.md)).
- **Each handler runs in a span** when [tracing](../tracing/README.md) is imported. For commands and queries it is the outermost middleware, also outside the observability.
- **Registration is by instance.** An instance reached through an alias is registered once.
- **The buses work inside one process.** Nothing is persisted or retried. For events that go to other processes, see [messaging](../messaging/README.md).

## Depends on / used by

- Uses: ddd-kit (`application`, `domain`, `infrastructure`), `DiscoveryModule` of `@nestjs/core` and the `LOGGER` token of [logging](../logging/README.md). It does not load pino (`src/cqrs/imports.spec.ts`).
- Used by: the application, [mcp](../mcp/README.md), which takes the bus tokens, and [metrics](../metrics/README.md), which provides `METRICS`.

## See also

[Flows](flows.md) · [Errors](../../operations/errors.md)
