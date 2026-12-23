# Metrics module

`/metrics` binds `IMetrics` of ddd-kit to OpenTelemetry and serves what it records to Prometheus. Issue #6.
One pull request. Checks: test-first with `pnpm vitest run src/metrics`, then `pnpm check`.

## Specs

Quoted from issue #6 and the owner's answers:

- S1: "Connects `IMetrics` to Prometheus and serves `/metrics`."
- S2: "Bus metrics come from `ObservabilityBusMiddleware`, never from patching the buses as the old kit did."
- S3: "To decide first: `prom-client` or OpenTelemetry" → "con opentelemetry".
- S4: "and how `/metrics` is protected" → "Token bearer obligatorio": "Ruta del adaptador, fuera de guards y prefijo. Sin token la app no arranca, salvo allowAnonymous explícito, como en /mcp."

## Design

- `MetricsModule.forRoot({ token?, allowAnonymous?, path? })`. Path `/metrics` by default. Global: it provides `METRICS`, the token that `CqrsModule` already looks for.
- An empty token counts as none. A token is always required once it is set, also with `allowAnonymous`.
- 401 carries `WWW-Authenticate` and no body. The token is compared in constant time.
- The kit owns its `MeterProvider` and does not register it as the global one of OpenTelemetry.
- `PrometheusExporter` is used without its own server: the route collects and serializes. Without `target_info` and scope labels, which would say the same for every metric.
- `@opentelemetry/api`, `sdk-metrics` and `exporter-prometheus` are optional peers that only `/metrics` loads. They need Node.js `>=22.15`, so the tests are left out below it, as with MikroORM.

## Tasks

- [x] T1 (S1-S4) Module, tests, README, ADR-0014, architecture docs. Inline. Branch `feat/metrics`. Risk: item 2 (authentication).

## Log

- L1 (user, verbatim): "Tenemos que hacer esta issue https://github.com/JSisques/nestjs-kit/issues/6"
- L2 (user): from a questionnaire, "Token bearer obligatorio (recomendada)"; for the library, "Explicame las diferencias y tradeoffs", and after the comparison, "con opentelemetry".
- L3 (T1 evidence): RED, `/metrics` did not exist. GREEN: `pnpm check` passes with 405 tests. S1 to S4 are proved by `src/metrics/metrics.module.spec.ts`, on Express and Fastify, and the isolation of OpenTelemetry by `src/cqrs/imports.spec.ts`.
