---
title: GraphQL
owner: JSisques
sources:
  - src/graphql/**
  - src/shared/describe-http-error.ts
  - src/shared/find-provider.ts
  - src/shared/permissions.ts
  - src/http/error-statuses.ts
verified: c285564
status: current
---

# GraphQL

`GraphqlModule` runs `@nestjs/graphql` on Apollo with the criteria inputs of the kit, its errors and a limit of complexity ([ADR-0018](../../decisions/0018-graphql-runs-on-apollo-without-subscriptions.md)). For usage and options, see [`/graphql` in the README](../../../README.md#graphql).

## Components (C4 level 3)

```mermaid
flowchart LR
    client["GraphQL client"]
    subgraph kit["/graphql"]
        limit["complexityLimit<br/>(Apollo plugin)"]
        arg["@CriteriaArg"]
        errors["formatErrors"]
    end
    apollo["Apollo Server<br/>through @nestjs/graphql"]
    resolvers["Resolvers of the application"]
    client -->|"POST /graphql"| apollo
    apollo -->|"Counts the operation with"| limit
    apollo -->|"Reads the arguments with"| arg
    arg -->|"Hands a Criteria to"| resolvers
    apollo -->|"Formats every error with"| errors
```

| Component | Responsibility | Code |
|---|---|---|
| `GraphqlModule` | Checks `maxComplexity` and builds the options of the driver | `src/graphql/graphql.module.ts` |
| `assertPermissionsRun` | Refuses `@RequirePermissions` on a field when its guards are off | `src/graphql/assert-permissions-run.ts` |
| `complexityLimit` | Refuses an operation above the limit, or one that cannot be counted | `src/graphql/complexity-limit.ts` |
| `formatErrors` | Gives each error its code and status, hides the internals and logs them | `src/graphql/format-errors.ts` |
| `CriteriaArg` | Builds the `Criteria` of the argument and checks its fields | `src/graphql/criteria-arg.decorator.ts` |
| `CriteriaInput` and the other inputs | The GraphQL types of the criteria | `src/graphql/criteria.input.ts` |

## Design notes

- **The limit is in `didResolveOperation`.** It is the first moment with the variables and the chosen operation, and no resolver has run.
- **What cannot be counted does not run.** Wrong variables and too many nodes answer 400. Apollo would answer 500 to an error of a plugin, so the kit sets the status.
- **A field costs at least 1.** `complexity` functions read arguments that nobody has checked yet, and multiply a selection that can cost 0: a negative page size would pay for the rest of the query, and a list of `__typename` would be free.
- **An interface costs what its objects declare.** The resolver that runs is that of an object, so the highest cost counts.
- **A `GraphQLError` without a code is hidden.** graphql-js throws one when it cannot serialize a value, with the value in its message.
- **A permission that nobody checks does not start.** NestJS runs no guard for a `@ResolveField` without `fieldResolverEnhancers: ['guards']` ([ADR-0019](../../decisions/0019-auth-is-a-global-guard-over-named-credentials.md)). The module reads the metadata of `src/shared/permissions.ts`, without importing `/auth`.
- **The global pipes do not see `Criteria`.** `@CriteriaArg` tells NestJS that the parameter is an `Object`: a `ValidationPipe` with `whitelist` would take the input for a `Criteria` and drop its filters.
- **`autoTransformHttpErrors` is off.** The `formatError` of the kit maps the `HttpException`, and needs what was thrown as it was.
- **The providers are looked up per error.** `ErrorStatuses` and `LOGGER` may not exist yet when the options of the driver are built.
- **No stacktrace by default.** Apollo sends it whenever `NODE_ENV` is not `production`.
- **Apollo stops after every `beforeApplicationShutdown`** (`stopOnApplicationShutdown`). Its drain closes the HTTP server and waits up to 10 seconds for the open responses, also those of other modules. The subscriptions of [tRPC](../trpc/README.md) end in that hook, so in `onModuleDestroy` it would wait for them in vain.
- **NestJS logs the error too.** `ProblemDetailsFilter` leaves what is not HTTP to NestJS, which writes an `ExceptionsHandler` entry for every exception of a resolver that is not an `HttpException`, also below 500, before the kit formats it. The kit leaves that as it is.
- **Tests run one copy of `graphql`.** `vitest.config.ts` points `graphql` to `index.js`: otherwise Vitest would give the sources another build than Node.js gives the libraries.

## Depends on / used by

- Uses: ddd-kit (`application`, `domain`, `graphql`, `infrastructure`, `transport`), `@nestjs/graphql`, `@nestjs/apollo`, `@apollo/server`, `graphql`, `graphql-query-complexity`, the statuses of [http](../http/README.md) if it is imported, and the `LOGGER` token of [logging](../logging/README.md). It does not load pino.
- Used by: GraphQL clients.

## See also

[Error catalog](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
