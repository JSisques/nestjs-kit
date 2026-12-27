---
title: Health
owner: JSisques
sources:
  - src/health/**
  - src/shared/assert-singleton.ts
  - src/shared/find-provider.ts
  - src/shared/to-route.ts
verified: 88e4191
status: current
---

# Health

`HealthModule` serves a liveness and a readiness probe from the health indicators of the application ([ADR-0010](../../decisions/0010-probes-are-routes-of-the-adapter.md)). For usage, routes and options, see [`/health` in the README](../../../README.md#health).

## Components (C4 level 3)

```mermaid
flowchart LR
    orchestrator["Orchestrator"]
    adapter["HTTP adapter<br/>(Express or Fastify)"]
    subgraph kit["/health"]
        module["HealthModule"]
        aggregator["HealthAggregator<br/>of ddd-kit"]
    end
    indicators["Classes with @HealthIndicator"]
    logger["LOGGER"]
    orchestrator -->|"GET /health/live and /health/ready"| adapter
    adapter -->|"Calls the routes of"| module
    module -->|"Checks readiness with"| aggregator
    aggregator -->|"Runs all, in parallel"| indicators
    module -->|"Writes the details of failures to"| logger
```

| Component | Responsibility | Code |
|---|---|---|
| `HealthModule` | Finds the indicators, registers the two routes and detects the shutdown | `src/health/health.module.ts` |
| `HealthIndicator` | Marks an indicator, and rejects at compile time a class that is not one | `src/health/health-indicator.decorator.ts` |
| `HealthAggregator` | Applies the timeout and combines the results; part of ddd-kit | `@jsisques/ddd-kit/application` |

## Design notes

- **The routes are registered in `onModuleInit`, not later.** After the init hooks NestJS adds its not-found handler, and Express never gets past it.
- **The shutdown is detected in `beforeClose` of the adapter.** NestJS calls it before any shutdown hook, so readiness changes before other modules start to close. The module wraps the original `beforeClose` and still calls it.
- **[`/grpc`](../grpc/README.md) serves the same readiness** as `grpc.health.v1.Health`, through `checkReadiness`, so both share one check.
- **Without an HTTP adapter there are no probes**, but the indicators are still checked for repeated names and scope, so a mistake stops the start there too.

## Depends on / used by

- Uses: ddd-kit (`application`, `infrastructure`, `transport`), `DiscoveryModule` and `HttpAdapterHost` of `@nestjs/core`, and the `LOGGER` token of [logging](../logging/README.md). It does not load pino.
- Used by: the orchestrator that runs the application, and [grpc](../grpc/README.md). [mikro-orm](../mikro-orm/README.md), [typeorm](../typeorm/README.md) and [jobs](../jobs/README.md) mark their indicators with `@HealthIndicator`.

## See also

[Flows](flows.md) · [Threat model](../../security/threat-model.md)
