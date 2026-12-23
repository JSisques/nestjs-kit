# Metrics of HTTP and of the process, and other destinations

Three additions to `/metrics` (`odd/tasks/metrics.md`, PR #32): issues #33, #34 and #35. Read those issues and the module first.
One pull request per task, stacked: each branch starts from the previous one. Checks: test-first with `pnpm vitest run src/metrics`, then `pnpm check`.

## Specs

From the issues and the owner's answers. "Las dos activas": "Como la observabilidad de los buses. Se apagan con http: false y process: false."

- S1 (#33): "`MetricsModule` records the duration of every request, on Express and Fastify", with "the histogram `http.server.request.duration` of the OpenTelemetry conventions, in seconds, with the method, the status and the route."
- S2 (#33): "The route is the template (`/orders/:id`), never the URL, so an id does not create a series." "It covers the requests that no handler sees. One that matches no route has no route label."
- S3 (#33): "It is on by default, and `http: false` turns it off."
- S4 (#34): "with the names of the OpenTelemetry conventions and read from Node.js on each scrape": "The CPU time and the resident memory of the process", "The used memory of the V8 heap", "The active and idle time of the event loop, from which its utilization is derived."
- S5 (#34): "It is on by default, and `process: false` turns it off."
- S6 (#35): "La app pasa el lector": "A `readers` option of `forRoot` takes metric readers of OpenTelemetry, which the application creates with the exporter that it wants": "Every metric of the module reaches them, next to `/metrics`."
- S7 (#35): "What is pending is sent when the application closes, and a failure to send it does not break the close."
- S8 (#35): "Sin token no se sirve": "Con otro destino configurado, la app arranca sin token y no hay ruta. Sin destino ni token sigue sin arrancar."

## Design

- **HTTP.** `http.server.request.duration`, unit `s`, bucket boundaries of the conventions (0.005 to 10), attributes `http.request.method`, `http.response.status_code` and `http.route`. In `/metrics` it is `http_server_request_duration`, in seconds, unlike the bus metrics, which ddd-kit records in milliseconds: the README says so.
  - Registered when the adapter is ready (`HttpAdapterHost.init$`, as `ContextModule` does), so it also covers what the body parser or a guard rejects.
  - Express: a middleware that waits for the `close` of the response and reads the route that Express matched. Express also takes module middlewares and the not-found handler under a prefix for routes, so the not-found handler of the adapter is wrapped to drop the route. Fastify: hooks, because a middleware gets the raw request, without the route. `onResponse` does not run when the client leaves, nor `onRequest` when CORS answers a preflight, so both are used and each request is recorded once.
  - A client that leaves before the answer is recorded without a status.
  - `/health` and `/metrics` are recorded as any other route; a query leaves them out by `http_route`.
- **Process.** Observable instruments, read when a reader collects: `process.cpu.time` (`cpu.mode`: `user`, `system`; `s`), `process.memory.usage` (`By`), `v8js.memory.heap.used` (per `v8js.heap.space.name`; `By`) and `nodejs.eventloop.time` (`nodejs.eventloop.state`: `active`, `idle`; `s`). All are absolute or cumulative readings: nothing is reset, so several readers do not disturb each other, and there is no timer to stop.
- **Readers.** `readers?: IMetricReader[]`, passed to the `MeterProvider`. Without `token` and `allowAnonymous`, at least one reader is needed to start, and no route is registered. `onApplicationShutdown` shuts the provider down, which flushes; a shutdown that rejects is logged as a warning through `LOGGER` or else the `ConsoleLogger` of ddd-kit, and never rejects the close.

## Tasks

- [x] T1 (S1-S3) HTTP. Branch `feat/metrics-http`, on `feat/metrics`. Worker (context backstop). Risk: none.
- [x] T2 (S4-S5) Process. Branch `feat/metrics-process`, on T1. Worker. Risk: none.
- [x] T3 (S6-S8) Readers. Branch `feat/metrics-readers`, on T2. Worker. Risk: item 2 (the start check of the token changes).

## Log

- L1 (user, verbatim): "Como de complicado es hacer esto? Qué queda fuera: métricas del proceso (CPU, memoria), métricas de las peticiones HTTP y otros destinos como OTLP. La issue no los pedía. y debería ir aqui o en ddd-kit?"
- L2 (user, verbatim): "Crea las issues correspondientes e implementalas, hazme las preguntas que necesites"
- L3 (user): from a questionnaire, "PRs apilados", "Las dos activas", "La app pasa el lector" and "Sin token no se sirve", as quoted in the specs.
- L4 (T1 evidence): RED, 18 of 20 new tests failed; the two of `http: false` passed, since nothing was recorded. GREEN: `pnpm check` passes. S1 to S3 are proved by `src/metrics/http-metrics.spec.ts` on Express and Fastify. The design of the routes changed as written above, after tests that failed.
- L5 (found, not fixed here): `ContextModule` throws an uncaught error in an application context, because `init$` emits there with no adapter. It is in 0.1.0. Reproduced; it needs its own issue.
- L6 (review): the native review approved 2da6601. Its two lenses found that a stream closed by its client lost the status already sent; fixed, with a test that failed before. A middleware of Express that answers by itself keeps its pattern as the route: documented, since it is bounded.
- L7 (T2 evidence): RED, 5 of 7 new tests failed; the two of `process: false` passed, since nothing was recorded. GREEN: `pnpm check` passes. S4 and S5 are proved by `src/metrics/process-metrics.spec.ts`. The queries of the README ran against a real Prometheus, with an application that blocks its event loop half of the time: utilization 0.54.
- L8 (T2 review): the native review approved bea4e80 without findings.
- L9 (T3 evidence): RED, 22 tests failed. GREEN: `pnpm check` passes. S6 to S8 are proved by `src/metrics/readers.spec.ts`. The first version also logged a failed export, by wrapping a private field of the reader; removed, because S7 only asks that the close does not break, and OpenTelemetry reports it to its own diagnostic logger. A real OpenTelemetry collector got every metric after a `SIGTERM`; with the destination down the application closed too, after 9 seconds of retries of the exporter.
- L10 (T3 verification and review): the independent verifier found S1 to S8 met, without blockers, in 280 combinations of token, `allowAnonymous` and readers. The native review approved f366763; its warning that a failing reader could cut the others short does not hold, because the SDK waits for all of them, which the tests also show. Corrected: the README said less than how long the close can wait, and `readers` accepts `undefined`, as `token` does. An exporter whose shutdown never settles hangs the close: left to the exporter.
