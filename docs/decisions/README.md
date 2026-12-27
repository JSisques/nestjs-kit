---
title: Architecture Decision Records
owner: JSisques
sources: []
verified: 88e4191
status: current
---

# Architecture Decision Records

Each file records one decision: what was decided, why, and what it costs.

| ADR | Decision | Status |
|-----|----------|--------|
| [0001](0001-the-kit-connects-ddd-kit-to-nestjs.md) | The kit connects ddd-kit to NestJS | Accepted |
| [0002](0002-cqrs-uses-the-buses-of-ddd-kit.md) | CQRS uses the buses of ddd-kit, not @nestjs/cqrs | Accepted |
| [0003](0003-one-package-with-a-subpath-per-module.md) | One package with a subpath per module | Accepted |
| [0004](0004-the-kit-supports-nestjs-12-only.md) | The kit supports NestJS 12 only | Accepted |
| [0005](0005-release-0-1-0-ships-five-modules.md) | Release 0.1.0 ships five modules | Accepted |
| [0006](0006-the-execution-context-has-its-own-subpath.md) | The execution context has its own subpath | Accepted |
| [0007](0007-logging-uses-pino-without-nestjs-pino.md) | Logging uses pino, without nestjs-pino | Accepted |
| [0008](0008-bus-observability-is-on-by-default-and-handlers-are-singletons.md) | Bus observability is on by default, and handlers are singletons | Accepted |
| [0009](0009-every-error-is-problem-details.md) | Every error is Problem Details, and each module declares its statuses | Accepted |
| [0010](0010-probes-are-routes-of-the-adapter.md) | Probes are routes of the adapter, and their details stay in the log | Accepted |
| [0011](0011-mikro-orm-comes-first-as-an-optional-peer.md) | MikroORM comes first, as an optional peer tested against PostgreSQL | Accepted |
| [0012](0012-the-outbox-and-inbox-share-the-transaction.md) | The outbox and the inbox share the transaction of the data | Accepted |
| [0013](0013-mcp-has-no-sessions-and-authenticates-each-request.md) | MCP has no sessions, and authenticates each request | Accepted |
| [0014](0014-metrics-use-opentelemetry-behind-a-token.md) | Metrics use OpenTelemetry, behind a token | Accepted |
| [0015](0015-event-store-appends-run-one-at-a-time.md) | The appends to the event store run one at a time | Accepted |
| [0016](0016-traces-cover-only-what-the-kit-knows.md) | Traces cover only what the kit knows | Accepted |
| [0017](0017-the-application-sets-the-principal-of-a-request.md) | The application sets the principal of a request | Accepted |
| [0018](0018-graphql-runs-on-apollo-without-subscriptions.md) | GraphQL runs on Apollo, with a required limit and without subscriptions | Accepted |
| [0019](0019-auth-is-a-global-guard-over-named-credentials.md) | `/auth` is a global guard over named credentials | Accepted |
| [0020](0020-messaging-uses-bullmq.md) | Messaging uses BullMQ | Accepted |
| [0021](0021-typeorm-writes-through-the-manager-of-the-unit-of-work.md) | TypeORM writes go through the manager of the unit of work | Accepted |
| [0022](0022-the-rate-limit-runs-before-authentication.md) | One rate limit, before authentication | Accepted |
| [0023](0023-trpc-routers-are-listed-providers-behind-the-auth-guard.md) | tRPC routers are listed providers, behind the guard of `/auth` | Accepted |
| [0024](0024-grpc-extends-the-transport-of-nestjs-and-shares-only-guards-and-pipes.md) | gRPC extends the transport of NestJS, and shares only guards and pipes | Accepted |
| [0025](0025-jobs-fail-fast-and-start-in-the-background.md) | Jobs fail fast when published, and start in the background | Accepted |
