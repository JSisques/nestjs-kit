---
title: "ADR-0006: The execution context has its own subpath"
owner: JSisques
sources:
  - src/context/**
verified: c285564
status: current
---

# ADR-0006: The execution context has its own subpath

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

`/context` opens the execution context of each request. It is a subpath of its own, not a part of `/logging`.

## Context

`/logging`, `/cqrs` and `/http` all read the context. Inside `/logging`, the other two would depend on logging.

## Consequences

- An application imports `ContextModule` even if it already imports the logging module.
- The other modules read the context through ddd-kit and do not import `/context`.

## Amendments

- **2026-12-24:** `/auth` and `/mcp` import `/context`, to set and read the principal of a request ([ADR-0017](0017-the-application-sets-the-principal-of-a-request.md), [ADR-0019](0019-auth-is-a-global-guard-over-named-credentials.md)). The other modules still do not. The decision stands.
