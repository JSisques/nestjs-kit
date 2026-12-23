---
title: Context
owner: JSisques
sources:
  - src/context/**
verified: ece3709
status: current
---

# Context

`ContextModule` runs every HTTP request inside an execution context with a correlation id. The other modules read that context through ddd-kit and never import this one ([ADR-0006](../../decisions/0006-the-execution-context-has-its-own-subpath.md)). For usage, see [`/context` in the README](../../../README.md#context).

## Components (C4 level 3)

```mermaid
flowchart LR
    subgraph kit["/context"]
        module["ContextModule"]
        open["openExecutionContext"]
    end
    adapter["HTTP adapter<br/>(Express or Fastify)"]
    transport["ddd-kit/transport<br/>executionContextFromHeaders"]
    application["ddd-kit/application<br/>runWithMessage"]
    module -->|"Registers it when the adapter exists"| adapter
    adapter -->|"Calls it for each request"| open
    open -->|"Reads the headers with"| transport
    open -->|"Runs the rest of the request in"| application
```

| Component | Responsibility | Code |
|---|---|---|
| `ContextModule` | Subscribes to `HttpAdapterHost.init$` and adds the middleware to the adapter | `src/context/context.module.ts:ContextModule` |
| `openExecutionContext` | Builds the context, writes the `x-correlation-id` response header and continues inside the context | `src/context/context.module.ts:openExecutionContext` |

## Design notes

- **It is a middleware of the adapter, not of a NestJS module.** NestJS adds module middlewares after the body parser, so a request that the parser rejects would have no context.
- **It carries no user or tenant.** `executionContextFromHeaders` of ddd-kit 0.3.0 always returns `userId`, `tenantId` and `causationId` as `null`, so a client cannot set them with a header.
- **Without HTTP it does nothing.** `init$` also emits in an application made with `NestFactory.createApplicationContext`, such as a worker, where there is no adapter. The module can be imported there.
- **It has no options.**

## Depends on / used by

- Uses: `@jsisques/ddd-kit/application`, `@jsisques/ddd-kit/transport`, `HttpAdapterHost` of `@nestjs/core`.
- Its context is read by: [logging](../logging/README.md), [cqrs](../cqrs/README.md) and [http](../http/README.md).

## See also

[Flows](flows.md) · [Threat model](../../security/threat-model.md)
