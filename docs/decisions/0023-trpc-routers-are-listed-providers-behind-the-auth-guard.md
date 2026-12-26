---
title: "ADR-0023: tRPC routers are listed providers, behind the guard of /auth"
owner: JSisques
sources:
  - src/trpc/**
  - src/auth/auth.guard.ts
verified: dd35feb
status: current
---

# ADR-0023: tRPC routers are listed providers, behind the guard of `/auth`

- **Status:** Accepted
- **Date:** 2026-12-26

## Decision

| What | Decision |
|---|---|
| Routers | Classes with a `router` property, listed by name in `forRoot`. A module of the application provides them |
| Builder | `trpc` of the kit, the only one that the module accepts. `trpc.procedure` asks for a credential, and `trpc.publicProcedure` does not |
| Authentication | The `AuthGuard` of `/auth`, once per HTTP request. Without `AuthModule`, the application needs `allowAnonymous` to start |
| Permissions | `requirePermissions`, a middleware that asks the same `IAuthorizer` |
| Errors | `trpcErrorFormatter` of ddd-kit, with the statuses of `HttpErrorsModule`, and `HttpException` as in REST. Never a stack |
| Batches | `maxBatchSize`, required |
| Subscriptions | Over SSE. `maxSubscriptions`, required, counts those that each user, or each IP address without one, has open in one instance |
| Token that expires | A subscription ends after `maxSubscriptionMs`, 15 minutes by default. The client reconnects, which authenticates again |

## Context

The scaffold serves tRPC next to REST, GraphQL and MCP ([#83](https://github.com/JSisques/nestjs-kit/issues/83)). NestJS has no official module for it.

| Alternative | Why not |
|---|---|
| Find the routers with a decorator, as the MCP tools | The type of `AppRouter` has to be known when compiling: the client would lose its types |
| A library with decorators, such as `nestjs-trpc` | One more dependency, and the errors, the context, the authentication and the limits would still have to be written |
| A third way to authenticate, or that of `/mcp` | The clients of tRPC are those of the web, with its credentials. The guard already authenticates once per request for GraphQL |
| Permissions in the `meta` of tRPC | Setting it twice keeps only the last one, and drops a permission in silence |
| Subscriptions over WebSocket | They need their own authentication, context and limits. It is why [`/graphql` refuses them](0018-graphql-runs-on-apollo-without-subscriptions.md) |
| `maxSubscriptions` optional | The rate limit counts one request however long it lasts, so a client could open connections without end |
| Authenticate an open subscription again from time to time | It also finds a revoked token, but it needs more code and calls the `IAuthenticator` for each open one. `IPrincipal` does not say when a token expires |

## Consequences

- A revoked token, or a permission that is taken away, keeps its open subscriptions for up to `maxSubscriptionMs`.
- `maxSubscriptions` is per instance: with three, a client can open three times as many.
- A client that vanishes without closing keeps its place for up to `maxSubscriptionMs`. Without another one, it gets a 429 when it reconnects, and tries again until that place is free. So does a client that is really over the limit, whose application sees it in `onConnectionStateChange` and not in `onError`.
- tRPC answers 200 to a subscription and sends its error as an event, so its 401, 403 and 429 are not in the HTTP status.
- `requirePermissions` needs `AuthModule`. Without it, its procedures answer 500.
- The transformer of tRPC cannot be set, so a `Date` arrives as text, as in REST. The types of the client say so.
- The check of the builder reads an internal of tRPC. An update of tRPC that hides it stops the start of the application, and does not open it.
