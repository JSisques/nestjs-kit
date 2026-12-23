---
title: "ADR-0008: Bus observability is on by default, and handlers are singletons"
owner: JSisques
sources:
  - src/cqrs/cqrs.module.ts
  - src/shared/assert-singleton.ts
verified: ece3709
status: current
---

# ADR-0008: Bus observability is on by default, and handlers are singletons

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

`/cqrs` adds the `ObservabilityBusMiddleware` of ddd-kit to the three buses, outside the middlewares of the application, unless `observability: false`. A handler is a singleton: a request-scoped or transient one stops the start.

## Context

An application that imports the buses wants to see what they handle without wiring it. The buses of ddd-kit receive each handler as an instance, once, so they cannot create one per request. The user and the correlation id of a request travel in the execution context.

## Consequences

- Every message writes a log entry, to the console when the application provides no logger.
- A handler cannot depend on a request-scoped provider.
