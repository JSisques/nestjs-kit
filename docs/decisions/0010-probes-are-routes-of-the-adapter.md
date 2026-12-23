---
title: "ADR-0010: Probes are routes of the adapter, and their details stay in the log"
owner: JSisques
sources:
  - src/health/health.module.ts
verified: ece3709
status: current
---

# ADR-0010: Probes are routes of the adapter, and their details stay in the log

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

`/health` registers liveness and readiness directly on the HTTP adapter, not with a controller. Liveness runs no indicator. Readiness answers with the status of each indicator, and writes the details and errors to the log only. It stops being ready when NestJS calls `beforeClose` of the adapter, the first step of the shutdown.

## Context

A probe has no credentials and no version, so a global prefix, a versioning or a global guard would break it. The details of an indicator can hold hosts, and anyone who reaches the service can read a probe. NestJS calls `onModuleDestroy` module by module, so a hook of this module would run after other modules had started to close.

## Consequences

- Global guards, interceptors and pipes cannot protect or change the probes, and they are not controllers in the route list of NestJS.
- To see why a dependency fails, read the log.
- The module replaces `beforeClose` of the adapter with one that calls it.
