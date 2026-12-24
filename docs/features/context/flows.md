---
title: Context flows
owner: JSisques
sources:
  - src/context/**
verified: e5e4ac5
status: current
---

# Flows

## A request gets its context

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant A as HTTP adapter
    participant M as openExecutionContext
    participant S as ddd-kit context store
    participant N as Body parser, NestJS, handler
    C->>A: Request
    A->>M: req, res, next
    M->>M: Choose the correlation id
    M->>A: Set x-correlation-id on the response
    M->>S: runWithMessage(context, next)
    S->>N: next()
    N->>S: currentExecutionContext()
    S-->>N: Context of this request
    N-->>C: Response, also for a 404 or an unreadable body
```

The correlation id is the first of these that exists (`executionContextFromHeaders` of ddd-kit):

1. The `x-correlation-id` header, when it has 1 to 128 characters, each an ASCII letter, a digit or one of `. _ : / + = @ -`. Any other value counts as missing; it is never cut to fit.
2. The trace id of a valid W3C `traceparent` header, version `00`.
3. A new UUID v7.

Nothing here rejects a request: a malformed header falls through to the next source.

Overlapping requests keep separate contexts, because on Node.js the store of ddd-kit uses `AsyncLocalStorage`. `src/context/context.module.spec.ts` covers this, the 404 and the unreadable body.

## A guard sets the principal

```mermaid
sequenceDiagram
    autonumber
    participant G as Guard of the application
    participant P as setPrincipal
    participant S as ddd-kit context store
    participant H as Controller
    participant B as Bus and handler
    G->>G: Authenticate the request
    G->>P: userId, tenantId
    P->>S: currentHandledMessage()
    S-->>P: Message of this request
    P->>P: Replace its context
    H->>S: currentExecutionContext()
    S-->>H: Context with the user and tenant
    H->>B: dispatch, ask or publish
    B->>S: Runs the handler in a context with the same user and tenant
```

When the current message is not the one of a request, `setPrincipal` throws and changes nothing: there is no request, or a command, query or event is being handled.
