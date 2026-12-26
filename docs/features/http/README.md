---
title: HTTP errors and validation
owner: JSisques
sources:
  - src/http/**
  - src/shared/find-provider.ts
  - src/shared/describe-http-error.ts
verified: 88e4191
status: current
---

# HTTP errors and validation

`HttpErrorsModule` answers every failed request with Problem Details (RFC 9457) and validates input with Standard Schema ([ADR-0009](../../decisions/0009-every-error-is-problem-details.md)). `@QueryCriteria` reads a `Criteria` from the query string. For usage and options, see [`/http` in the README](../../../README.md#http).

## Components (C4 level 3)

```mermaid
flowchart TB
    subgraph app["Application"]
        root["Root module"]
        feature["Feature module"]
        controller["Controller"]
    end
    subgraph kit["/http"]
        module["HttpErrorsModule"]
        statuses["ErrorStatuses"]
        filter["ProblemDetailsFilter"]
        pipe["ProblemDetailsValidationPipe"]
        criteria["@QueryCriteria"]
    end
    ddd["ddd-kit/transport<br/>toProblemDetails, validateInput, parseCriteria"]
    root -->|"forRoot(options)"| module
    feature -->|"forFeature(statuses)"| statuses
    module -->|"Registers globally"| filter
    module -->|"Registers globally"| pipe
    filter -->|"Looks up the status of a code in"| statuses
    controller -->|"Receives filters and pages from"| criteria
    pipe -->|"Reports the issues with"| ddd
    criteria -->|"Parses the raw query string with"| ddd
    filter -->|"Describes the error with"| ddd
```

| Component | Responsibility | Code |
|---|---|---|
| `HttpErrorsModule` | `forRoot` registers the filter and the pipe for the whole application; `forFeature` declares statuses | `src/http/http-errors.module.ts` |
| `ErrorStatuses` | Holds the declared statuses and rejects two different ones for a code | `src/http/error-statuses.ts` |
| `ProblemDetailsFilter` | Turns any exception of an HTTP request into Problem Details, and logs those from 500 on | `src/http/problem-details.filter.ts` |
| `ProblemDetailsValidationPipe` | The `StandardSchemaValidationPipe` of NestJS, failing with every issue | `src/http/problem-details-validation.pipe.ts` |
| `QueryCriteria` | Passes the raw query string to `parseCriteria`, because each framework parses brackets its own way | `src/http/query-criteria.decorator.ts` |

## Design notes

- **`HttpException`s use a registry of their own.** The application may declare a code such as `NOT_FOUND` with another status, and that must not change the status of the exception. `/graphql` shares it, in `src/shared/describe-http-error.ts`.
- **The kit's own statuses can be overridden, declarations cannot disagree.** `ErrorStatuses` keeps the declared codes apart from the registry of ddd-kit.
- **Other transports are left alone.** The filter returns without acting when the context is not `http`, such as GraphQL or RPC.

## Depends on / used by

- Uses: ddd-kit (`application`, `infrastructure`, `transport`), NestJS 12 and the `LOGGER` token of [logging](../logging/README.md). It does not need pino.
- Used by: the application, and [mcp](../mcp/README.md), [graphql](../graphql/README.md), [trpc](../trpc/README.md) and [grpc](../grpc/README.md), which read the statuses that `ErrorStatuses` holds.

## See also

[Flows](flows.md) · [Errors](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
