# Documentation of nestjs-kit

`@jsisques/nestjs-kit` is a library of NestJS modules for the parts every application repeats, built on the contracts of `@jsisques/ddd-kit`. To use the kit, read the [README of the project](../README.md); these documents explain how it works inside and why.

## Start here

- [Run it locally](operations/local-setup.md): `pnpm install`, then `pnpm check`
- [System context](architecture/c4-context.md): what surrounds the kit, and how its modules depend on each other
- [Glossary](glossary.md): the terms that these documents use

## Features

| Feature | What it does | Flows |
|---|---|---|
| [context](features/context/README.md) | Opens the execution context of each request | [Request](features/context/flows.md) |
| [logging](features/logging/README.md) | Binds `ILogger` and the logger of NestJS to pino | None |
| [cqrs](features/cqrs/README.md) | Provides the buses and registers their handlers | [Startup, dispatch, publish](features/cqrs/flows.md) |
| [clock](features/clock/README.md) | Binds `IClock` to the clock of the system | None |
| [http](features/http/README.md) | Answers errors with Problem Details and validates input | [Errors, validation](features/http/flows.md) |
| [health](features/health/README.md) | Serves liveness and readiness | [Readiness, shutdown](features/health/flows.md) |
| [mikro-orm](features/mikro-orm/README.md) | Unit of work, repositories, outbox, inbox, event store and dead letter queue on PostgreSQL | [Save, relay, inbox, append](features/mikro-orm/flows.md) |
| [typeorm](features/typeorm/README.md) | Unit of work, repositories, outbox, inbox, event store and dead letter queue on PostgreSQL | None |
| [mcp](features/mcp/README.md) | Serves commands and queries as MCP tools | [Tool call](features/mcp/flows.md) |
| [graphql](features/graphql/README.md) | Runs GraphQL on Apollo with criteria, errors and a complexity limit | None |
| [auth](features/auth/README.md) | Asks each route and GraphQL resolver for a credential and its permissions | [Request](features/auth/README.md#flow-of-a-request) |
| [metrics](features/metrics/README.md) | Records `IMetrics` and serves it to Prometheus | [Scrape](features/metrics/README.md#flow-of-a-scrape) |
| [messaging](features/messaging/README.md) | Sends the outbox and handles events, with the backend that is chosen | [Event](features/messaging/README.md#flow-of-an-event) |
| [jobs](features/jobs/README.md) | Runs, schedules and publishes background jobs, with BullMQ on Redis or PostgreSQL, or a backend of the application | [Run and shutdown](features/jobs/README.md#flow-of-a-run) |
| [rate-limit](features/rate-limit/README.md) | Limits the requests of each client | [Request](features/rate-limit/README.md#flow-of-a-request) |
| [tracing](features/tracing/README.md) | Traces the buses and the messaging with OpenTelemetry | [Event](features/tracing/README.md#flow-of-an-event) |
| [trpc](features/trpc/README.md) | Serves tRPC routers with the errors, authentication and limits of the kit | [Subscription](features/trpc/README.md#flow-of-a-subscription) |
| [grpc](features/grpc/README.md) | Serves gRPC with the context, errors and health of the kit | [Call](features/grpc/README.md#flow-of-a-call) |

## Decisions

The [index of ADRs](decisions/README.md) lists every decision with its status.

## Operations and security

- [Release and publish](operations/release-and-publish.md): from a merged pull request to npm
- [Error catalog](operations/errors.md): what each error means, at startup and in a request
- [Threat model](security/threat-model.md): what the kit protects, and what it leaves to the application

## Keeping this current

Every document but this index lists the code it describes (`sources`) and the commit it was last checked at (`verified`). Run `/skill:architecture-docs check` to see what changed since, and `/skill:architecture-docs update` to bring it up to date.
