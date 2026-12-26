# Tracing module

`/tracing` traces the buses and the messaging of the kit with OpenTelemetry. Issue #80.
One pull request, branch `feat/tracing`. Checks: test-first with `pnpm vitest run src/tracing src/cqrs`, then `pnpm check`.

## Specs

Quoted from issue #80:

- S1: "A command that asks a query and publishes an event gives nested spans, with the names of the handlers"
- S2: "A handler that fails marks its span as an error"
- S3: "An event sent through the outbox continues the trace in the consumer, also after a retry"
- S4: "An event stored before this version is still delivered"
- S5: "The logs have the ids of the trace, and stay the same when there is none": "each line written inside a trace has its `trace_id` and `span_id`"
- S6: "No span has payloads, headers or tokens"
- S7: "Without an SDK, nothing is exported, and an application that does not use traces needs no new dependency"
- S8: "The README has a complete example with OTLP, and explains the difference between the correlation id and the trace id"
- S9: "The application starts the SDK and chooses where to send the traces. The HTTP requests and the database already have public instrumentations, so the kit does not repeat them."
- S10 (to check): "Whether the public instrumentations of HTTP, PostgreSQL and BullMQ work with ES modules and the supported versions."

## Design

- **A module, `TracingModule`, not middlewares of the application**: a bus middleware does not know the name of the handler, nor sees each event handler. Imported as `ContextModule`, once, in the root module: no `forRoot`, no options.
- **`src/shared/tracing.ts`** has no import of OpenTelemetry. It holds the tracing of the process (`installTracing(tracing)`), and what the other modules call: `runInSpan(name, fn, event?)`, which only runs `fn` when nothing is installed; `withTraceContext(event)`, which returns the same event without a trace; and `traceIds()`. `/cqrs`, `/logging`, `/messaging`, `/mikro-orm` and `/typeorm` import it, so none loads OpenTelemetry (S7).
  - One per process, not a provider: OpenTelemetry itself is, the application builds its own outbox, and pino is built before any module can be asked.
- **`src/tracing`** has the module, whose constructor installs an implementation over `@opentelemetry/api` only, with the tracer `@jsisques/nestjs-kit`. No dependency on an SDK.
- **Buses.** Commands and queries: a bus middleware added before every other one, also before observability, so the span holds the unit of work with its commit, and the observability entry has the ids. Its name is the class of the handler, or of the message when no decorated handler takes it. Domain events: one span for each handler, by wrapping the instance given to `subscribe`. Kind `INTERNAL`.
- **Outbox.** `SqlOutbox.append` stores an optional `traceContext` field in the JSON of the event: what the global propagator injects, without the baggage, which can hold private data. No migration. An event without it is as before (S4). An application that uses another `IOutbox` does not get it.
- **Consumer.** The span of an `@IntegrationEventHandler` is of kind `CONSUMER`, named as its class, and its parent is the `traceContext` of the raw event. It wraps the whole `handle` closure of `MessagingModule`, so an invalid payload marks it too. Each attempt, redelivery and replay is another span of the same trace. A missing or invalid `traceContext` starts a new trace, or goes on in the active one, and never rejects the event. The handler still gets an event without `traceContext`.
- **Errors.** Status `ERROR` and the attribute `error.type` with the name of the error. No message, stack or `recordException`: they can hold data of the user (S6). The error is thrown unchanged. No other attribute.
- **Logs.** The mixin of `createPino` adds `trace_id` and `span_id` of the active span, only when its context is valid.

## Tasks

- [x] T1 (S1-S7) Code and tests. Delegated. Risk: item 3 (changes shared code of the buses, the outbox and the logs).
- [x] T2 (S8-S10) Run the README example against real services, README, ADR-0016, docs. Inline.

## Log

- L1 (user, verbatim): "tenemos que hacer la issue 80"
- L2 (T1 evidence): RED with an empty `TracingModule`, 19 failures in `src/tracing`; GREEN, `pnpm check` passes with 1145 tests. The parent read the whole diff.
- L3 (T2 evidence, S8-S10): the example of the README ran with the packed kit against Jaeger, PostgreSQL and Redis containers, as ES modules, on Node.js 22.24 (Express), 24.24 (Fastify) and 26.15 (Express), and with the loader hook on the three with either adapter. One trace held the HTTP request, the command with its SQL and commit, the query, and both attempts of the consumer; the pending spans were sent on SIGTERM. HTTP and `pg` do not need the loader hook. No instrumentation declares support for BullMQ 6, and none is needed.
- L4 (verification): an independent verifier found no defect. It ran one probe on `main` and on the branch, without `TracingModule`: buses, consumer, outbox and logs behave the same.
- L5 (review): the native review approved, with two suggestions: the consumer took baggage from `traceContext`, and an event with its own `toJSON` was stored without it.
- L6 (user, verbatim): "Corrige los dos avisos si". Fixed, with tests that failed before.
