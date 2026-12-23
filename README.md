# @jsisques/nestjs-kit

[![ci](https://github.com/JSisques/nestjs-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/JSisques/nestjs-kit/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/JSisques/nestjs-kit)](LICENSE)

NestJS modules for the parts every application repeats: logging, CQRS, HTTP errors, health checks. It complements [`@jsisques/ddd-kit`](https://github.com/JSisques/ddd-kit): ddd-kit defines the contracts without a framework, and this kit connects them to NestJS.

> **Status:** not on npm yet, and no module is implemented. The [roadmap](ROADMAP.md) lists what comes first.

## Which kit does a piece belong to?

| The piece | Goes in |
|---|---|
| Works without NestJS: a port, a base class, a pure function | `ddd-kit` |
| Needs a NestJS module, decorator, guard, filter, pipe or interceptor | `nestjs-kit` |
| Connects a ddd-kit port to a library that NestJS applications share (TypeORM, Kafka...) | `nestjs-kit`, in its own subpath |
| Knows about one product | The application |

## Modules

Each module is a subpath, so an application installs only the libraries of the modules it imports.

| Subpath | What it does | Release |
|---|---|---|
| `/logging` | Binds the `ILogger` port and adds the correlation id of the request to each entry | `0.1.0` |
| `/cqrs` | Registers the command, query and event buses of ddd-kit, finds their handlers and applies the middlewares | `0.1.0` |
| `/http` | Turns exceptions into Problem Details (RFC 9457) and validates input with Standard Schema | `0.1.0` |
| `/health` | Serves liveness and readiness from the `HealthAggregator` of ddd-kit | `0.1.0` |

## Requirements

- NestJS 12
- Node.js `^20.19.0 || ^22.13.0 || >=24`
- An ESM project

## Documentation

- [Roadmap](ROADMAP.md): what is planned and what waits for a decision
- [Decisions](docs/decisions/README.md): why the kit is built this way
- [Local setup](docs/operations/local-setup.md) and [release and publish](docs/operations/release-and-publish.md)

## License

[MIT](LICENSE)
