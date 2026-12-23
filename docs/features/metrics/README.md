---
title: Metrics
owner: JSisques
sources:
  - src/metrics/**
  - src/shared/**
verified: d08f979
status: current
---

# Metrics

`MetricsModule` binds the `IMetrics` of ddd-kit to OpenTelemetry and serves what it records to Prometheus ([ADR-0014](../../decisions/0014-metrics-use-opentelemetry-behind-a-token.md)). For usage and options, see [`/metrics` in the README](../../../README.md#metrics).

## Components (C4 level 3)

```mermaid
flowchart LR
    prometheus["Prometheus"]
    adapter["HTTP adapter<br/>(Express or Fastify)"]
    recorders["ObservabilityBusMiddleware<br/>and the application"]
    subgraph kit["/metrics"]
        module["MetricsModule"]
        metrics["OpenTelemetryMetrics<br/>(METRICS)"]
    end
    otel["MeterProvider and Prometheus<br/>exporter of OpenTelemetry"]
    prometheus -->|"GET /metrics with a bearer token"| adapter
    adapter -->|"Calls the route of"| module
    module -->|"Checks the token and reads"| metrics
    recorders -->|"Record in"| metrics
    metrics -->|"Aggregates and serializes with"| otel
```

| Component | Responsibility | Code |
|---|---|---|
| `MetricsModule` | Global module; provides `METRICS`, registers the route and checks the token | `src/metrics/metrics.module.ts` |
| `OpenTelemetryMetrics` | Creates one instrument per metric name, and writes them in the format of Prometheus | `src/metrics/open-telemetry-metrics.ts` |

## Flow of a scrape

```mermaid
sequenceDiagram
    autonumber
    actor P as Prometheus
    participant M as MetricsModule
    participant O as OpenTelemetryMetrics
    P->>M: GET /metrics
    alt no token, or another one
        M-->>P: 401 with WWW-Authenticate
    else the token, or anonymous access without one
        M->>O: serialize()
        O-->>M: Every metric since the start
        M-->>P: 200 in the text format
    end
```

## Design notes

- **The route is registered in `onModuleInit`, not later**, for the same reason as [the probes](../health/README.md#design-notes).
- **The server of the exporter is not used.** It would open another port without authentication, and its handler answers without the version of the format in `Content-Type`.
- **The token is compared through a hash, in constant time**, so the time of the answer says nothing about it.
- **`METRICS` belongs to [cqrs](../cqrs/README.md)**, which looks for it when the application starts. The order of the imports does not matter.

## Depends on / used by

- Uses: ddd-kit (`application`), `@opentelemetry/sdk-metrics`, `@opentelemetry/exporter-prometheus`, `HttpAdapterHost` of `@nestjs/core` and the `METRICS` token of [cqrs](../cqrs/README.md).
- Used by: `CqrsModule`, the application and Prometheus.

## See also

[Threat model](../../security/threat-model.md)
