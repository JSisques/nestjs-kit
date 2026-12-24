---
title: "ADR-0001: The kit connects ddd-kit to NestJS"
owner: JSisques
sources:
  - src/*/index.ts
verified: c285564
status: current
---

# ADR-0001: The kit connects ddd-kit to NestJS

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

| What | Decision |
|---|---|
| Purpose | The kit ships the NestJS code that applications repeat: modules, decorators, guards, filters, pipes and interceptors |
| Relation to ddd-kit | It complements [`@jsisques/ddd-kit`](https://github.com/JSisques/ddd-kit). Contracts and framework-free logic stay there; this kit binds them to NestJS and does not define them again |
| Direction | `nestjs-kit` depends on `ddd-kit`, never the other way round |
| Real adapters | An adapter that NestJS applications share (TypeORM, Prometheus, a broker) belongs here, in its own subpath |
| Origin | Together, both kits replace [`sisques-labs/nestjs-kit`](https://github.com/sisques-labs/nestjs-kit) |

## Context

The old kit mixed framework-free domain code with NestJS code, so a project without NestJS could not use its domain part. ddd-kit took the framework-free part. Its [ADR-0010](https://github.com/JSisques/ddd-kit/blob/main/docs/decisions/0010-the-kit-defines-how-to-work.md) leaves real adapters to each application, which means every NestJS application would write the same ones.

## Consequences

- An application keeps only the adapters that are specific to it.
- When a module needs a contract that ddd-kit lacks, the contract is added to ddd-kit first.
- A change in ddd-kit can force a release of this kit.
