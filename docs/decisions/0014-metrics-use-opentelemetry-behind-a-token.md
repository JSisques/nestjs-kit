---
title: "ADR-0014: Metrics use OpenTelemetry, behind a token"
owner: JSisques
sources:
  - src/metrics/**
verified: c285564
status: current
---

# ADR-0014: Metrics use OpenTelemetry, behind a token

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

| What | Decision |
|---|---|
| Library | OpenTelemetry (`sdk-metrics` and `exporter-prometheus`), as optional peers |
| Source of the bus metrics | `ObservabilityBusMiddleware` of ddd-kit, through the `METRICS` token. The buses are not patched |
| gRPC calls | `rpc.server.call.duration`, recorded by the interceptor of `/grpc`, which finds the recorder by a token of `src/shared` ([#85](https://github.com/JSisques/nestjs-kit/issues/85)) |
| Endpoint | `/metrics`, a route of the HTTP adapter, as the probes (ADR-0010) |
| Protection | A bearer token of the module. Without one there is no route, unless it sets `allowAnonymous`; without `readers` either, the application does not start |
| Other destinations | The application passes metric readers of OpenTelemetry in `readers` |

## Context

`prom-client` also fits `IMetrics`, is lighter and runs on every Node.js that the kit supports, but it only speaks Prometheus. OpenTelemetry is a standard with other destinations, such as OTLP, so another one can be added without changing library. Applications only see `IMetrics` either way.

Metrics name the commands of the application and say how often each one fails. As with `/mcp` (ADR-0013), forgetting to protect them must be an error, not a public page. The guards of the application cannot do it: they expect a user, and Prometheus only sends the token of its configuration.

## Consequences

- OpenTelemetry needs Node.js `>=22.15`. The minimum of the kit does not change (ADR-0004), because the peers are optional. On an older Node.js, `vitest.config.ts` leaves the tests of `src/metrics` out and says so.
- `exporter-prometheus` is still `0.x`: each of its minor releases may break, so the peer range accepts one, and each new one needs a release of the kit.
- The application installs the exporters of its other destinations. The kit does not register its `MeterProvider` as the global one, so the instrumentations of OpenTelemetry do not write to `/metrics`.
- Each instance serves its own metrics: Prometheus has to scrape every one, not the load balancer.
