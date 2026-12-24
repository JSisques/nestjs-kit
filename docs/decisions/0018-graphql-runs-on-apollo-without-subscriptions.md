---
title: "ADR-0018: GraphQL runs on Apollo, with a required limit and without subscriptions"
owner: JSisques
sources:
  - src/graphql/**
verified: e5e4ac5
status: current
---

# ADR-0018: GraphQL runs on Apollo, with a required limit and without subscriptions

- **Status:** Accepted
- **Date:** 2026-12-24

## Decision

| What | Decision |
|---|---|
| Driver | `@nestjs/apollo` with Apollo Server 5, on Express and Fastify |
| Shape | `GraphqlModule.forRoot` wraps `GraphQLModule` and takes the other options of the driver |
| Limit | `maxComplexity` is required, and counted by an Apollo plugin with `graphql-query-complexity` |
| Errors | The `formatError` of Apollo, with `toGraphQLError` of ddd-kit |
| Subscriptions | Not accepted |

## Context

Mercurius, the other driver of NestJS, runs on Fastify only, and the kit supports Express and Fastify.

The driver, the errors and the limit only work together, so the module registers them instead of giving pieces that each application has to assemble.

The right limit depends on the schema of each application. A default would be a number that nobody chose.

The cost of an operation depends on its variables, which a validation rule does not get. A plugin sees them, after parsing and validation and before any resolver.

The WebSocket server of `@nestjs/apollo` also runs queries and mutations, and skips the plugins of Apollo: with subscriptions, a client could get around the limit. Nobody has asked for them.

## Consequences

- An application cannot use the module without choosing a limit.
- A field costs 1, so a list costs the same whatever its page size, unless the application declares `complexity`.
- Subscriptions need their own decision, with a limit that covers the WebSocket server.
- Apollo Server 6 waits until `@nestjs/apollo` takes it, and `graphql` stays on 16.x, which is what Apollo Server 5 takes.
