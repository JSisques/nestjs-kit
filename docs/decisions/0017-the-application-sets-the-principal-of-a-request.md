---
title: "ADR-0017: The application sets the principal of a request"
owner: JSisques
sources:
  - src/context/**
verified: e5e4ac5
status: current
---

# ADR-0017: The application sets the principal of a request

- **Status:** Accepted
- **Date:** 2026-12-24

## Decision

`/context` exports `setPrincipal(principal)`, which fills the user and tenant of the current request. The application calls it once the request is authenticated.

## Context

The context opens before the body parser, so it exists before anyone is authenticated, and a guard cannot wrap the handler that runs after it ([#21](https://github.com/JSisques/nestjs-kit/issues/21)).

| Alternative | Why not |
|---|---|
| Read them from headers | Any client could act as another user |
| Put it in `/auth` ([#8](https://github.com/JSisques/nestjs-kit/issues/8)) | An application with its own guard would need that module. `/auth` can call `setPrincipal` instead |
| Add a contract to ddd-kit first (ADR-0001) | None is missing: `IPrincipal` and `toAuthContext` exist, and `/context` creates the message of the request, so it can replace its context |
| Pass the context to each `dispatch` and `ask` | Every caller has to remember, and `publish` takes none |

## Consequences

- It works from a guard, a middleware or an interceptor.
- `setPrincipal` checks nothing: whoever calls it answers for the principal.
- It throws outside a request, and while a command, query or event is handled: those run as the user they were sent with.
- `/mcp` still authenticates its own requests. An anonymous one runs as the principal that a global guard set, if any.
