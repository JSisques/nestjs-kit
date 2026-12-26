---
title: Metrics
owner: JSisques
sources:
  - src/metrics/**
  - src/shared/bearer-token.ts
  - src/shared/find-provider.ts
  - src/shared/grpc-calls.ts
  - src/shared/to-route.ts
verified: 133a561
status: current
---

# Metrics

`MetricsModule` binds the `IMetrics` of ddd-kit to OpenTelemetry, records the duration of the HTTP requests and the gRPC calls and the use of the process, serves all of it to Prometheus and sends it to the readers of the application ([ADR-0014](../../decisions/0014-metrics-use-opentelemetry-behind-a-token.md)). For usage and options, see [`/metrics` in the README](../../../README.md#metrics).

## Components (C4 level 3)

```mermaid
flowchart LR
    prometheus["Prometheus"]
    adapter["HTTP adapter<br/>(Express or Fastify)"]
    recorders["ObservabilityBusMiddleware<br/>and the application"]
    subgraph kit["/metrics"]
        module["MetricsModule"]
        metrics["OpenTelemetryMetrics<br/>(METRICS)"]
        http["recordHttpRequests"]
        grpcCalls["grpcCallRecorder"]
        process["observeProcess"]
    end
    grpc["openContext of /grpc"]
    grpc -->|"Tells of each call that ended"| grpcCalls
    grpcCalls -->|"Records its duration in"| metrics
    otel["MeterProvider and Prometheus<br/>exporter of OpenTelemetry"]
    readers["Metric readers of the application<br/>(such as OTLP)"]
    otel -->|"Sends through"| readers
    prometheus -->|"GET /metrics with a bearer token"| adapter
    adapter -->|"Calls the route of"| module
    module -->|"Checks the token and reads"| metrics
    recorders -->|"Record in"| metrics
    adapter -->|"Tells of each request"| http
    http -->|"Records its duration in"| metrics
    metrics -->|"Reads on each collection"| process
    metrics -->|"Aggregates and serializes with"| otel
```

| Component | Responsibility | Code |
|---|---|---|
| `MetricsModule` | Global module; provides `METRICS`, checks the token, registers the route, shuts the readers down on close and starts the recording of HTTP requests and of the process | `src/metrics/metrics.module.ts` |
| `recordHttpRequests` | Records the duration of every request, with the template of its route | `src/metrics/http-metrics.ts` |
| `grpcCallRecorder` | Records the duration of every gRPC call, by method and code | `src/metrics/grpc-metrics.ts` |
| `observeProcess` | Observes the CPU time, the resident memory, the V8 heap and the event loop time | `src/metrics/process-metrics.ts` |
| `OpenTelemetryMetrics` | Creates one instrument per metric name, writes them in the format of Prometheus and shuts the readers down | `src/metrics/open-telemetry-metrics.ts` |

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
- **HTTP requests are recorded from `HttpAdapterHost.init$`**, as [the context](../context/README.md) is opened, so what the body parser or a guard rejects is recorded too.
- **Express: the route is read when the response closes.** A module middleware and the not-found handler under a global prefix are routes for Express, so the not-found handler of NestJS is wrapped to drop the route.
- **Fastify needs two hooks.** `onResponse` does not run when the client leaves first, and `onRequest` does not run when an earlier hook answers, as a CORS preflight.
- **gRPC calls are recorded by `/grpc`**, which finds the recorder by the token `GRPC_RECORDER`. The status is the one that is sent, after an unexpected failure is hidden. `CANCELLED` is recorded when the connection closes without one.
- **The process is read only when the metrics are collected.** The instruments are observable and give totals or current values: there is no timer to stop and nothing is reset.
- **Without a token or `allowAnonymous`, no route is registered.** The application then needs one reader or more to start.
- **The readers are shut down in `onApplicationShutdown`**, after the server has closed. A shutdown that rejects is logged as a warning and does not reject the close.
- **A failed export is not in the log.** `PeriodicExportingMetricReader` keeps it to the diagnostic logger of OpenTelemetry, which the application sets.
- **The server of the exporter is not used.** It would open another port without authentication, and its handler answers without the version of the format in `Content-Type`.
- **The token is compared through a hash, in constant time**, so the time of the answer says nothing about it.
- **`METRICS` belongs to [cqrs](../cqrs/README.md)**, which looks for it when the application starts. The order of the imports does not matter.

## Depends on / used by

- Uses: ddd-kit (`application`), `@opentelemetry/sdk-metrics`, `@opentelemetry/exporter-prometheus`, `HttpAdapterHost` and `ModuleRef` of `@nestjs/core`, `LOGGER` of [logging](../logging/README.md) and the `METRICS` token of [cqrs](../cqrs/README.md).
- Used by: `CqrsModule`, [grpc](../grpc/README.md), the application, Prometheus and the destinations of the readers.

## See also

[Threat model](../../security/threat-model.md)
