---
title: Clock
owner: JSisques
sources:
  - src/clock/**
verified: 18d97ee
status: current
---

# Clock

`ClockModule` provides the `IClock` of ddd-kit to every module of the application. For usage, see [`/clock` in the README](../../../README.md#clock).

| Component | Responsibility | Code |
|---|---|---|
| `ClockModule` | Global module; provides `SystemClock` under `CLOCK` | `src/clock/clock.module.ts` |
| `CLOCK` | The token of the port | `src/clock/tokens.ts` |

## Design notes

- **It has no options.** A test replaces the clock with `overrideProvider(CLOCK)`.
- **[cqrs](../cqrs/README.md) does not use it.** `CqrsModule` has its own `SystemClock` to measure how long the handlers take: with the `FixedClock` of a test, every duration would be zero.

## Depends on / used by

- Uses: `@jsisques/ddd-kit/infrastructure`. It needs no optional peer and imports no other module (`src/cqrs/imports.spec.ts`).
- Used by: the application.
