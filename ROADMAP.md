# Roadmap

What is pending in the kit. The decisions behind it are in the [ADRs](docs/decisions/README.md).

When a piece is planned, add it to a release with its issue. When its release is on npm, remove it from here.

## 0.2.0

| Module | What it would connect | Issue |
|---|---|---|
| `/mikro-orm` | Repositories, `Criteria`, `IUnitOfWork`, `IOutbox` and `IInbox` to MikroORM 7 on PostgreSQL. Everything is done; only the release is pending | [#19](https://github.com/JSisques/nestjs-kit/issues/19) |

## Next

| Module | What it would connect | Issue |
|---|---|---|
| `/mcp` | `McpToolRegistry` to a NestJS controller. Everything is done; only the release is pending | [#10](https://github.com/JSisques/nestjs-kit/issues/10) |
| `/graphql` | The `graphql` subpath of ddd-kit to `@nestjs/graphql` on Apollo: criteria inputs, errors and a complexity limit. Everything is done; only the release is pending | [#7](https://github.com/JSisques/nestjs-kit/issues/7) |
| `/mikro-orm` | `IEventStore` to PostgreSQL. Everything is done; only the release is pending | [#43](https://github.com/JSisques/nestjs-kit/issues/43) |
| `/metrics` | `IMetrics`, the duration of HTTP requests and the use of the process to Prometheus, and to other destinations, through OpenTelemetry. Everything is done; only the release is pending | [#6](https://github.com/JSisques/nestjs-kit/issues/6), [#33](https://github.com/JSisques/nestjs-kit/issues/33), [#34](https://github.com/JSisques/nestjs-kit/issues/34), [#35](https://github.com/JSisques/nestjs-kit/issues/35) |
| `/messaging` | `OutboxRelay` and `IMessagePublisher` / `IMessageConsumer` to the backend that the application chooses: BullMQ on Redis. Everything is done; only the release is pending | [#9](https://github.com/JSisques/nestjs-kit/issues/9) |
| `/jobs` | `IJobHandler` and `IJobPublisher`, with schedules, to the backend that the application chooses: BullMQ on Redis or PostgreSQL, or its own. Everything is done; only the release is pending | [#102](https://github.com/JSisques/nestjs-kit/issues/102), [#108](https://github.com/JSisques/nestjs-kit/issues/108) |
| `/auth` | `IAuthenticator` and `IAuthorizer` to a global guard. Everything is done; only the release is pending | [#8](https://github.com/JSisques/nestjs-kit/issues/8) |
| `/rate-limit` | A limit of requests per client for REST, GraphQL and MCP, in memory or Redis. Everything is done; only the release is pending | [#79](https://github.com/JSisques/nestjs-kit/issues/79) |
| `/tracing` | OpenTelemetry traces to the handlers of the buses and of the messaging, and to the logs. Everything is done; only the release is pending | [#80](https://github.com/JSisques/nestjs-kit/issues/80) |
| `/trpc` | tRPC routers that are providers, with the context, errors, authentication and limits of the kit. Everything is done; only the release is pending | [#83](https://github.com/JSisques/nestjs-kit/issues/83) |
| `/grpc` | gRPC methods of controllers, with the context, errors and health of the kit, and its authentication, limits, metrics and traces. Everything is done; only the release is pending | [#84](https://github.com/JSisques/nestjs-kit/issues/84), [#85](https://github.com/JSisques/nestjs-kit/issues/85) |
| `/typeorm` | Repositories, `Criteria` to query builder, `IUnitOfWork`, `IOutbox` and `IInbox`, `IDeadLetterQueue` and `IEventStore`, on PostgreSQL. Everything is done; only the release is pending | [#5](https://github.com/JSisques/nestjs-kit/issues/5) |
| `/clock` | `IClock` to the clock of the system, which a test can replace. Everything is done; only the release is pending | [#125](https://github.com/JSisques/nestjs-kit/issues/125) |

## Later

Not planned as issues, because no project of the owner needs them yet: MongoDB, KurrentDB and a schema registry.
