---
title: "ADR-0016: Traces cover only what the kit knows"
owner: JSisques
sources:
  - src/tracing/**
  - src/shared/tracing.ts
  - src/shared/sql-outbox.ts
  - src/cqrs/cqrs.module.ts
  - src/messaging/messaging.module.ts
  - src/jobs/job-runner.ts
  - src/jobs/job-publisher.ts
  - src/logging/create-pino.ts
verified: ebd02a1
status: current
---

# ADR-0016: Traces cover only what the kit knows

- **Status:** Accepted
- **Date:** 2026-12-26

## Decision

| What | Decision |
|---|---|
| Library | `@opentelemetry/api`, as an optional peer that only `/tracing` loads. The application starts the SDK and chooses the exporter |
| Spans | One for each command, query, domain event handler, integration event handler and run of a job. HTTP, gRPC and the database belong to the public instrumentations |
| Activation | `TracingModule`, imported once. It installs the tracing of the whole process in `src/shared/tracing.ts`, which the other modules call |
| Outbox | The context of the trace goes in the JSON of the event, in an optional field `traceContext`, without the baggage |
| Jobs | The context goes next to the data, in the `telemetry.metadata` option of BullMQ, without the baggage. The span has the name of the queue |
| Failures | Status `ERROR` and the name of the error. Never its message or stack |
| Private data in the other spans | `PrivateDataRemover`, a span processor that the application adds to its SDK |

## Context

A middleware of a bus gets the message, but not the name of its handler, and it sees a batch of events instead of each handler. So the application cannot add these spans as it adds the unit of work: `CqrsModule`, which registers the handlers, has to do it.

OpenTelemetry has one tracer provider, one context manager and one propagator for each process. The outbox and pino are built where no module can be injected, such as an outbox that the application creates. One tracing for each process fits both, and an option that nobody remembers to pass cannot cut a trace.

A new column for the context would need a migration in every application, and the queue would still need a field in the event. The event is stored as JSON, so a new field needs none, and it also reaches the dead letters.

MikroORM writes the values of a query in the text of the SQL, without an option to send them apart, so the instrumentation of `pg` exports them. The kit creates none of those spans, but it offers `/mikro-orm`, and masking SQL is code that each application would copy and could get wrong. So the masking is in the kit, and the spans are still of the instrumentations.

## Consequences

- An event stored by an earlier version has no `traceContext`. It is delivered as before, and its handler starts a trace.
- Everyone who reads the outbox, the queue or the dead letters sees one more field in the event. The handler does not get it.
- With two applications in one process, as in some tests, importing `TracingModule` in one traces both.
- The span of a command covers the unit of work, so it includes the commit. That of a handler of events covers only the handler.
- The message of an error is only in the log, whose entry has the id of the trace.
- `PrivateDataRemover` uses `onEnding`, which OpenTelemetry marks as experimental. A test fails if an update of the SDK stops calling it.
- An outbox that is not of the kit does not keep the trace. Nor does a backend of jobs of the application, unless it gives `traceContext` back.
