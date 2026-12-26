---
title: Rate limit
owner: JSisques
sources:
  - src/rate-limit/**
  - src/shared/client-address.ts
  - src/shared/rate-limit.ts
  - src/shared/grpc-calls.ts
  - src/shared/find-provider.ts
verified: c101ad0
status: current
---

# Rate limit

`RateLimitModule` limits how many requests a client can send, over REST, GraphQL, tRPC, MCP and gRPC, before the application authenticates or runs anything ([ADR-0022](../../decisions/0022-the-rate-limit-runs-before-authentication.md)). For usage and options, see [`/rate-limit` in the README](../../../README.md#rate-limit).

## Components (C4 level 3)

```mermaid
flowchart LR
    client["Client"]
    adapter["HTTP adapter<br/>(Express or Fastify)"]
    app["Routes, GraphQL, tRPC and MCP<br/>of the application"]
    redis[("Redis<br/>(optional)")]
    subgraph kit["/rate-limit"]
        module["RateLimitModule"]
        memory["MemoryCounter"]
        redisCounter["openRedisCounter"]
    end
    grpc["openContext of /grpc"]
    client -->|"Sends requests to"| adapter
    client -->|"Calls"| grpc
    grpc -->|"Asks before it reads the message"| module
    adapter -->|"Asks first"| module
    adapter -->|"Under the limit, runs"| app
    module -->|"Counts in"| redisCounter
    module -->|"Without redis, counts in"| memory
    redisCounter -->|"Counts in"| redis
    redisCounter -->|"While Redis is down, counts in"| memory
```

| Component | Responsibility | Code |
|---|---|---|
| `RateLimitModule` | Validates the options, adds the check to the adapter, finds the rule and the client of each request and rejects it | `src/rate-limit/rate-limit.module.ts` |
| `@RateLimit`, `@SkipRateLimit` | Set the rule of a method | `src/rate-limit/decorators.ts` |
| `clientAddress` | Groups IPv6 addresses by /64 and reads IPv4-mapped ones as IPv4 | `src/shared/client-address.ts` |
| `MemoryCounter` | Fixed windows in memory, up to 100 000 | `src/rate-limit/memory-counter.ts` |
| `openRedisCounter` | Fixed windows in Redis, with memory as fallback | `src/rate-limit/redis-counter.ts` |
| `skipRateLimit` | Marks a route of the adapter as never limited | `src/shared/rate-limit.ts` |

## Flow of a request

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant A as HTTP adapter
    participant M as RateLimitModule
    participant S as Redis or memory
    C->>A: Request
    A->>M: check, with the rule of the route
    alt the route is skipped
        M-->>A: continue
    else
        opt the application has a key
            M->>S: read the invalid credentials of the address
            Note over M: 429 if they reach the limit, else run key
        end
        M->>S: count the hash of rule and client
        S-->>M: count and time left
        alt within the limit
            M-->>A: continue
        else over the limit
            M-->>A: HttpException 429
            A-->>C: 429 with Retry-After
        end
    end
```

## Design notes

- **The check is added at the start of `adapter.init`**, which is wrapped from `HttpAdapterHost.init$`. CORS is then in place, so a browser can read the 429 and preflights are not counted. The body parser, the middlewares of the modules, the guards, Apollo and `/mcp` come later. Only what `app.use()` added before runs first, as `ContextModule`, so a 429 has its `x-correlation-id`. An application context without HTTP has no adapter, and opens no connection.
- **Express: the route is found in the router.** It is the first route that serves the method, matches the path and has a rule or the metadata of NestJS. Several share a path when NestJS chooses by version or host, which it does inside the handler: every rule of them applies, so none hides the limit of another. A middleware of a module is a route too, and has neither.
- **Fastify: the rule travels in the route config.** NestJS wraps the handler of a path with parameters and loses its metadata. Before the routes are registered, the rule of each controller method is merged into its route config, so `@RouteConfig` can be in any order. A middleware gets the request of Node.js, without the route, so the `onRequest` hook of the adapter keeps the request of Fastify for it. A hook of Fastify would come too late: NestJS adds that of the middlewares before it creates the modules.
- **gRPC: `/grpc` finds the module by the token `GRPC_LIMITER`** and calls `checkCall`, which shares everything after the route with HTTP. The rule comes from the `microservices:pattern` metadata of the controllers, and is kept by path. A controller can name its service with or without the package: when several handlers match, every rule applies.
- **The key is a SHA-256** of the rule, the kind of client and the client: its size is bounded, and Redis holds no personal data.
- **Invalid credentials have a count of their own**, by address, that is read before `key` runs. An address over it is refused without verifying anything. The requests that are in flight at once are all verified.
- **An error of `key` is thrown after the count**, so a client cannot repeat it without limit.
- **A second `forRoot` stops the start**: each one would count every request.
- **Redis is loaded with a dynamic import**, only with `redis`. One script counts and sets the expiry. No command waits for Redis to be back: there is no offline queue, `commandTimeout` is 500 ms, a connection that answers nothing for as long is dropped (`socketTimeout`), and the start does not wait.
- **One `Redis error` per outage.** The outage ends when the client is ready again or a command succeeds.
- **No timers.** An expired count is replaced when its client comes back, or dropped as the oldest.

## Depends on / used by

- Uses: ddd-kit (`application`, `infrastructure`, `transport`), `ioredis` (optional), `HttpAdapterHost`, `DiscoveryService`, `MetadataScanner` and `ModuleRef` of `@nestjs/core`, and `LOGGER` of [logging](../logging/README.md).
- Used by: the application, and [grpc](../grpc/README.md), by token. [health](../health/README.md) and [metrics](../metrics/README.md) skip their routes with `src/shared/rate-limit.ts`, without importing this module.

## See also

[Threat model](../../security/threat-model.md)
