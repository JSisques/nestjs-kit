---
title: "ADR-0007: Logging uses pino, without nestjs-pino"
owner: JSisques
sources:
  - src/logging/**
verified: c285564
status: current
---

# ADR-0007: Logging uses pino, without nestjs-pino

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

`/logging` binds `ILogger` to `pino`, an optional peer. It does not depend on `nestjs-pino`.

## Context

The application needs one logger for its own entries and for those of NestJS, with the correlation id of ddd-kit. `pino` is enough for that. `nestjs-pino` 5 needs a newer Node.js than the kit supports ([ADR-0004](0004-the-kit-supports-nestjs-12-only.md)).

## Consequences

- The kit has its own adapter for the `LoggerService` of NestJS.
- There is no automatic entry per request, which `nestjs-pino` would give.
