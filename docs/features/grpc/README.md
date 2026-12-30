---
title: gRPC
owner: JSisques
sources:
  - src/grpc/**
  - src/context/request-message.ts
  - src/health/health.module.ts
  - src/http/error-statuses.ts
  - src/shared/client-address.ts
  - src/shared/describe-http-error.ts
  - src/shared/find-provider.ts
  - src/shared/grpc-calls.ts
verified: 133a561
status: current
---

# gRPC

`connectGrpc` adds to an HTTP application a gRPC microservice with the context, the errors and the health of the kit ([ADR-0024](../../decisions/0024-grpc-extends-the-transport-of-nestjs-and-shares-only-guards-and-pipes.md)). For usage and options, see [`/grpc` in the README](../../../README.md#grpc).

## Components (C4 level 3)

```mermaid
flowchart LR
    client["gRPC client"]
    subgraph kit["/grpc"]
        connect["connectGrpc"]
        server["KitGrpcServer"]
        context["openContext"]
        errors["GrpcErrorsFilter"]
        health["GrpcHealth"]
    end
    handlers["Controllers of the application"]
    readiness["HealthModule"]
    modules["/rate-limit and /metrics"]
    context -->|"Counts and measures each call with"| modules
    client -->|"Calls"| server
    server -->|"Runs each call inside"| context
    server -->|"Runs the methods of"| handlers
    server -->|"Serves"| health
    health -->|"Asks"| readiness
    connect -->|"Creates"| server
    connect -->|"Adds"| errors
    errors -->|"Ends the failed calls of"| handlers
```

| Component | Responsibility | Code |
|---|---|---|
| `connectGrpc` | Connects the microservice, shares the guards and pipes, adds the filter and drains at shutdown | `src/grpc/connect-grpc.ts` |
| `KitGrpcServer` | Starts the application before the port, adds the context interceptor, the health and the reflection | `src/grpc/kit-grpc-server.ts` |
| `openContext` | A server interceptor of grpc-js that runs each call in its context, asks the rate limit, records the duration, and hides and logs the failures that never reach the filter | `src/grpc/open-context.interceptor.ts` |
| `OpenStreamsInterceptor` | With `maxStreams`, counts the open streams of each client and refuses those over it | `src/grpc/open-streams.interceptor.ts` |
| `GrpcErrorsFilter` | Gives each error its status, and logs the unexpected ones | `src/grpc/grpc-errors.filter.ts` |
| `GrpcHealth` | `grpc.health.v1.Health` over the readiness of `HealthModule` | `src/grpc/grpc-health.ts` |

## Flow of a call

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant I as openContext
    participant N as ServerGrpc of NestJS
    participant G as Guards and pipes
    participant H as Handler
    participant F as GrpcErrorsFilter
    C->>I: call with metadata
    I->>I: context from x-correlation-id or traceparent
    alt over the rate limit
        I-->>C: RESOURCE_EXHAUSTED and retry-after
    end
    I->>N: every event of the call, inside the context
    N->>G: run the guards
    opt over maxStreams
        N-->>C: RESOURCE_EXHAUSTED
    end
    N->>G: run the pipes
    G->>H: run
    alt the handler answers
        H-->>C: metadata with x-correlation-id, messages, OK
    else something throws
        H->>F: error
        F->>F: status of ddd-kit, log from 500 on
        F-->>C: status and grpc-status-details-bin
    end
```

## Shutdown

```mermaid
sequenceDiagram
    autonumber
    participant N as NestJS
    participant A as beforeClose of the adapter
    participant H as GrpcHealth
    participant S as KitGrpcServer
    participant M as Modules
    N->>A: app.close() or a signal
    A->>H: close
    H-->>H: NOT_SERVING to the watchers, and end their calls
    A->>S: tryShutdown, for up to gracePeriod
    S-->>A: calls finished, or cut
    A-->>N: drained
    N->>M: onModuleDestroy and the rest of the shutdown
    N->>N: close the HTTP server
```

A signal starts it only with `app.enableShutdownHooks()`.

## Design notes

- **The interceptor is of grpc-js, not of NestJS.** NestJS runs its interceptors after the guards. It is added first, before those of `channelOptions`. It replaces `sendStatus` of the call, because grpc-js answers with it on its own when a response cannot be serialized.
- **The limit and the metrics are in that interceptor too.** It runs before the message is read, and `sendStatus` sees every final status. It finds the other modules by token when the application has started (`src/shared/grpc-calls.ts`), so `/grpc` loads neither ioredis nor OpenTelemetry.
- **`maxStreams` is in an interceptor of NestJS,** the only step after every guard, when the user is known, and before the handler. It is only there with the option. `KitGrpcServer` tells it which methods answer with a stream, from their definition: grpc-js gives the same call to a stream of the client with one answer. grpc-js emits `cancelled` in every call that ends, also in one that ends well, once its status is sent: a client that does not read keeps its place until then.
- **Cookies are left out** of the request that it opens, so `/auth` and the `key` of `/rate-limit` cannot take one.
- **The start of the application is shared.** With two `connectGrpc`, NestJS starts both ports at once, and each one would run the hooks of the modules.
- **It enters the context at each event of the call.** grpc-js starts a call of one request when the message arrives, not the metadata.
- **`emit` of each call is bound to its context.** A paused call emits what it holds where it is resumed, which can be outside of it.
- **A call that fails before an answer gets the correlation id in its trailers.** Sending metadata first would tell the client that the call was answered, and gRPC clients only retry those that were not.
- **Guards and pipes are read live** from the `ApplicationConfig` of the application, so those added after `connectGrpc` apply too. It reads the private one of the microservice to do it.
- **Optional providers are read from `ModuleRef`.** `app.get()` would end the process when there is none, because `NestFactory` does that for an error of the application.
- **The transport calls `app.init()`.** `startAllMicroservices()` comes before `listen()`, and the port must not open before the modules have started.
- **The calls drain in `beforeClose`,** which NestJS calls first of all. The HTTP server is still open meanwhile, and `HealthModule` already answers 503.
- **One timer polls for every watcher.** They need no credentials, so each one must not add checks of its own.
- **`grpc-health-check` gives only the definition of the service.** Its implementation answers a stored status.
- **`reflection` covers the services of the application.** The health service is not listed.

## Depends on / used by

- Uses: ddd-kit (`application`, `infrastructure`, `transport`, `grpc`), `@nestjs/microservices`, `@grpc/grpc-js`, `@grpc/proto-loader`, `grpc-health-check` and `@grpc/reflection` only when used, the request of [context](../context/README.md), the readiness of [health](../health/README.md) and the statuses of [http](../http/README.md) if they are imported, and the `LOGGER` token of [logging](../logging/README.md). It does not load pino.
- Used by: gRPC clients.

## See also

[Error catalog](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
