# Roadmap

What is pending in the kit. The decisions behind it are in the [ADRs](docs/decisions/README.md).

When a piece is planned, add it to a release with its issue. When its release is on npm, remove it from here.

## Release 0.1.0

Decided by [ADR-0005](docs/decisions/0005-release-0-1-0-ships-four-modules.md). Built in this order; `/context`, `/logging`, `/cqrs` and `/http` are implemented and wait for the release:

| Order | Module | Issue |
|---|---|---|
| 1 | `/context`: execution context of each request | [#1](https://github.com/JSisques/nestjs-kit/issues/1) |
| 2 | `/logging`: logger | [#1](https://github.com/JSisques/nestjs-kit/issues/1) |
| 3 | `/cqrs`: buses, handler discovery and middlewares | [#2](https://github.com/JSisques/nestjs-kit/issues/2) |
| 4 | `/http`: Problem Details filter, Standard Schema pipe and `Criteria` of the query string | [#3](https://github.com/JSisques/nestjs-kit/issues/3) |
| 5 | `/health`: liveness and readiness | [#4](https://github.com/JSisques/nestjs-kit/issues/4) |

## Later

Candidates taken from [`sisques-labs/nestjs-kit`](https://github.com/sisques-labs/nestjs-kit), which this kit replaces. None is scheduled, and each one needs its own decisions first.

| Module | What it would connect | Issue |
|---|---|---|
| `/typeorm` | Repositories, `Criteria` to query builder, `IUnitOfWork`, `IOutbox` and `IInbox` | [#5](https://github.com/JSisques/nestjs-kit/issues/5) |
| `/metrics` | `IMetrics` to Prometheus, with a `/metrics` endpoint | [#6](https://github.com/JSisques/nestjs-kit/issues/6) |
| `/graphql` | The `graphql` subpath of ddd-kit to `@nestjs/graphql` | [#7](https://github.com/JSisques/nestjs-kit/issues/7) |
| `/auth` | `IAuthenticator` and `IAuthorizer` to guards | [#8](https://github.com/JSisques/nestjs-kit/issues/8) |
| `/messaging` | `OutboxRelay` and `IMessagePublisher` / `IMessageConsumer` to a broker | [#9](https://github.com/JSisques/nestjs-kit/issues/9) |
| `/mcp` | `McpToolRegistry` to a NestJS controller | [#10](https://github.com/JSisques/nestjs-kit/issues/10) |

Not planned as issues, because no project of the owner needs them yet: MongoDB, KurrentDB and a schema registry.
