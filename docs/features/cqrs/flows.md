---
title: CQRS flows
owner: JSisques
sources:
  - src/cqrs/cqrs.module.ts
  - src/cqrs/decorators.ts
  - src/shared/assert-singleton.ts
  - src/shared/find-provider.ts
verified: c285564
status: current
---

# Flows

The behaviour inside the buses belongs to ddd-kit and was checked against its version 0.7.0.

## Startup

```mermaid
sequenceDiagram
    autonumber
    participant N as NestJS
    participant M as CqrsModule
    participant D as DiscoveryService
    participant B as Buses
    N->>M: onModuleInit
    opt observability is not false
        M->>M: Find LOGGER and METRICS, or use the defaults
        M->>B: use(ObservabilityBusMiddleware)
    end
    M->>B: use(each middleware of the options, in order)
    M->>D: getProviders()
    D-->>M: Providers of every module
    loop each decorated instance
        M->>M: assertSingleton
        M->>B: register or subscribe
    end
    Note over N,B: Any error here stops the start
```

Use the buses from `onApplicationBootstrap`: that is what the README promises. NestJS runs the hooks of global modules first, so they are usually ready in the `onModuleInit` of other modules too, but do not rely on it.

## Dispatch a command

A query follows the same path with `ask`.

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller
    participant B as Command bus
    participant O as Observability
    participant M as Application middlewares
    participant H as Handler
    C->>B: dispatch(command)
    B->>B: Take the context of the current message or request
    B->>O: handle
    O->>M: next()
    M->>H: execute(command)
    H-->>M: Result or error
    M-->>O: Result or error
    alt success
        O->>O: Record metrics, log info
    else the handler or a middleware failed
        O->>O: Record metrics, log error
    end
    O-->>B: The same result or error
    B-->>C: The same result or error
```

- Without a current context, the bus creates one with a new correlation id.
- A command without a handler rejects with `HandlerNotFoundException`, from inside the middlewares, so observability records it.
- A middleware that calls `next()` twice makes the second call fail.
- Observability records the metrics `bus.message` and `bus.message.duration`. A logger or a metrics adapter that throws loses its own record and nothing else.

## Publish events

```mermaid
sequenceDiagram
    autonumber
    participant P as Publisher
    participant B as Event bus
    participant M as Middlewares
    participant H1 as First handler
    participant H2 as Second handler
    P->>B: publish(events)
    B->>M: Once for the whole batch
    M->>H1: handle(event)
    alt success
        H1-->>M: Done
        M->>H2: handle(event)
        H2-->>P: Done, then the next event
    else the first handler fails
        H1-->>P: Its error. No later handler or event runs
    end
```

- Delivery is sequential: events in order, and the handlers of each event in the order they were registered.
- **A failure leaves the batch half delivered.** What earlier handlers did stays done, and there is no retry.
- Each handler runs in the context of its event: the correlation of the event, and the user and tenant of the publisher.
- The entry of observability takes the correlation id of the publisher, not of the event, so it is `null` when something publishes outside a request or a message.
