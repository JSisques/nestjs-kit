---
title: Context
owner: JSisques
sources:
  - src/context/**
verified: 88e4191
status: current
---

# Context

`ContextModule` runs every HTTP request inside an execution context with a correlation id. The other modules read that context through ddd-kit; only `/auth`, `/mcp`, `/trpc` and `/grpc` import this one, to set and read the principal ([ADR-0006](../../decisions/0006-the-execution-context-has-its-own-subpath.md)). For usage, see [`/context` in the README](../../../README.md#context).

## Components (C4 level 3)

```mermaid
flowchart LR
    subgraph kit["/context"]
        module["ContextModule"]
        open["openExecutionContext"]
        principal["setPrincipal"]
    end
    adapter["HTTP adapter<br/>(Express or Fastify)"]
    transport["ddd-kit/transport<br/>executionContextFromHeaders"]
    application["ddd-kit/application<br/>runWithMessage"]
    module -->|"Registers it when the adapter exists"| adapter
    adapter -->|"Calls it for each request"| open
    open -->|"Reads the headers with"| transport
    open -->|"Runs the rest of the request in"| application
    guard["Guard of the application"] -->|"Gives the authenticated principal to"| principal
    principal -->|"Fills the context of the current request in"| application
```

| Component | Responsibility | Code |
|---|---|---|
| `ContextModule` | Subscribes to `HttpAdapterHost.init$` and adds the middleware to the adapter | `src/context/context.module.ts:ContextModule` |
| `openExecutionContext` | Builds the context, writes the `x-correlation-id` response header and continues inside the context | `src/context/context.module.ts:openExecutionContext` |
| `setPrincipal` | Replaces the user and tenant in the context of the current request, and keeps the name of the credential | `src/context/request-message.ts:setPrincipal` |
| `currentPrincipal` | Returns them with the credential. `/auth` exports it | `src/context/request-message.ts:currentPrincipal` |

## Design notes

- **It is a middleware of the adapter, not of a NestJS module.** NestJS adds module middlewares after the body parser, so a request that the parser rejects would have no context.
- **No header sets the user or tenant.** `executionContextFromHeaders` of ddd-kit 0.8.0 always returns `userId`, `tenantId` and `causationId` as `null`, so a client cannot choose them. Only `setPrincipal` fills them in the context of a request; `/mcp` runs each tool in a context of its own, with the principal of its token ([ADR-0017](../../decisions/0017-the-application-sets-the-principal-of-a-request.md)).
- **Without HTTP it does nothing.** `init$` also emits in an application made with `NestFactory.createApplicationContext`, such as a worker, where there is no adapter. The module can be imported there.
- **It has no options.**

## Depends on / used by

- Uses: `@jsisques/ddd-kit/application`, `@jsisques/ddd-kit/transport`, `HttpAdapterHost` of `@nestjs/core`.
- Its context is read by: [logging](../logging/README.md), [cqrs](../cqrs/README.md), [http](../http/README.md), [graphql](../graphql/README.md), [trpc](../trpc/README.md) and [mcp](../mcp/README.md).
- [grpc](../grpc/README.md) opens a context of its own for each call, with `RequestMessage` and `runWithPrincipal`, which are internal.
- `setPrincipal` and `currentPrincipal` are used by: [auth](../auth/README.md), which in GraphQL also takes the headers of the request from `RequestMessage`. [mcp](../mcp/README.md) uses `runWithPrincipal`, which is internal.

## See also

[Flows](flows.md) · [Threat model](../../security/threat-model.md)
