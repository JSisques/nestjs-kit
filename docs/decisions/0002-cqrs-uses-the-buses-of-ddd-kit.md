---
title: "ADR-0002: CQRS uses the buses of ddd-kit, not @nestjs/cqrs"
owner: JSisques
sources:
  - src/cqrs/cqrs.module.ts
  - src/cqrs/decorators.ts
verified: c285564
status: current
---

# ADR-0002: CQRS uses the buses of ddd-kit, not @nestjs/cqrs

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

The `/cqrs` module provides the command, query and event buses of ddd-kit through dependency injection. Decorators of this kit mark the handlers, and the module finds and registers them when the application starts. The kit does not depend on `@nestjs/cqrs`.

## Context

`@nestjs/cqrs` has no middleware. ddd-kit relies on it for the execution context, the unit of work, the inbox and the metrics ([ddd-kit ADR-0014](https://github.com/JSisques/ddd-kit/blob/main/docs/decisions/0014-buses-take-middleware-and-carry-an-execution-context.md)). The old kit worked around that by patching the buses.

Alternatives not chosen:

- **A bridge to `@nestjs/cqrs`:** familiar to NestJS teams, but it loses the middlewares.
- **Both:** two ways to do the same thing, both to maintain.

## Consequences

- Aggregates stay free of NestJS imports, which `@nestjs/cqrs` asks them to have (`AggregateRoot`).
- A project that uses `@nestjs/cqrs` has to change its decorators and bus imports to adopt `/cqrs`. The other modules must work without it.
- NestJS sagas are not available. ddd-kit has its own decision pending about them.
