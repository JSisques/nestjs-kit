---
title: "ADR-0004: The kit supports NestJS 12 only"
owner: JSisques
sources:
  - package.json
  - .github/workflows/ci.yml
  - tests/toolchain/**
verified: c285564
status: current
---

# ADR-0004: The kit supports NestJS 12 only

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

The kit supports NestJS 12, from 12.7.0, and ships ESM only. It supports the same Node.js versions as ddd-kit: `^20.19.0 || ^22.13.0 || >=24`.

## Context

NestJS 12 ships as ESM, as ddd-kit does. Supporting NestJS 11 too would add a CI matrix and compatibility code.

The kit uses pieces that NestJS added after 12.0.0, and before 12.7.0 a response that failed after its headers were sent looked complete to the client. The `check-lowest-peers` job of CI runs the tests on the lowest version of each peer.

Vitest 5 emits the decorator metadata that NestJS needs to inject by type, so the tests need no extra compiler. `tests/toolchain/dependency-injection.spec.ts` fails if that stops being true.

## Consequences

- A project on NestJS 11 has to upgrade before it uses the kit.
- With `isolatedModules`, TypeScript requires `import type` for a type that appears in a decorated signature, and a type leaves no metadata. A port that is an interface is therefore injected with a token.
- A library that needs a newer Node.js than the kit cannot be a required dependency. `nestjs-pino` 5 (Node `>=22.12`) and `nestjs-cls` 7 (Node `>=22`) are two examples.
