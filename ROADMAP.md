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
| `/messaging` | `OutboxRelay` and `IMessagePublisher` / `IMessageConsumer` to BullMQ on Redis. Everything is done; only the release is pending | [#9](https://github.com/JSisques/nestjs-kit/issues/9) |
| `/auth` | `IAuthenticator` and `IAuthorizer` to a global guard. Everything is done; only the release is pending | [#8](https://github.com/JSisques/nestjs-kit/issues/8) |

## Later

Candidates taken from [`sisques-labs/nestjs-kit`](https://github.com/sisques-labs/nestjs-kit), which this kit replaces. `/typeorm` is in progress.

| Module | What it would connect | Issue |
|---|---|---|
| `/typeorm` | Repositories, `Criteria` to query builder, `IUnitOfWork`, `IOutbox` and `IInbox`, `IDeadLetterQueue` and `IEventStore`, on PostgreSQL. The unit of work, the repositories, the outbox, the inbox and the dead letter queue are done | [#5](https://github.com/JSisques/nestjs-kit/issues/5) |

Not planned as issues, because no project of the owner needs them yet: MongoDB, KurrentDB and a schema registry.
