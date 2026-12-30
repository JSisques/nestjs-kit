---
title: "ADR-0024: gRPC extends the transport of NestJS, and shares only guards and pipes"
owner: JSisques
sources:
  - src/grpc/**
  - src/health/health.module.ts
  - src/context/request-message.ts
verified: 133a561
status: current
---

# ADR-0024: gRPC extends the transport of NestJS, and shares only guards and pipes

- **Status:** Accepted
- **Date:** 2026-12-26

## Decision

| What | Decision |
|---|---|
| Transport | `KitGrpcServer` extends `ServerGrpc` of NestJS. `connectGrpc` adds it to the HTTP application, on a port of its own |
| Context | A server interceptor of grpc-js opens it and runs every event of the call inside, so it is there before the guards. It adds `x-correlation-id` to the answer, or to the trailers of a call that fails before one |
| Limits and metrics | In the same interceptor: it runs before the message is read and sees the final status. `/rate-limit` and `/metrics` give it what to call, by tokens of `src/shared`, so `/grpc` loads neither ioredis nor OpenTelemetry |
| Streams | Up to 100 open calls per connection, unless `channelOptions` says otherwise. grpc-js has no limit. `maxStreams`, optional, counts those that each user, or each IP address without one, has open in one instance. It has no default, which would break who already uses `connectGrpc` ([#117](https://github.com/JSisques/nestjs-kit/issues/117)) |
| Global enhancers | The guards and pipes of the application apply, read from its `ApplicationConfig` on each use. Its filters and interceptors do not |
| Errors | One global filter on the microservice, with the codes of ddd-kit. The interceptor hides and logs the failures that never reach it, such as a `null` answer |
| Health | Handlers of the kit over the service definition of `grpc-health-check`. `Check` runs the readiness of `HealthModule`, and `Watch` polls while someone watches. No `HealthModule`, no health service |
| Startup | The transport calls `app.init()` before it opens the port |
| Shutdown | The calls drain in `beforeClose` of the HTTP adapter, for up to `gracePeriod` |
| Optional libraries | `grpc-health-check` and `@grpc/reflection` are loaded only when they are used |

## Context

The kit serves the gRPC methods of an application that also serves HTTP ([#84](https://github.com/JSisques/nestjs-kit/issues/84)). Authentication, limits, metrics and traces of the calls came with [#85](https://github.com/JSisques/nestjs-kit/issues/85). NestJS has a gRPC transport, but a hybrid application gives its microservice all of its global enhancers or none, and closes it after it has destroyed its modules.

| Alternative | Why not |
|---|---|
| Open the context in an interceptor of NestJS | It runs after the guards, and authentication writes the user in the context |
| Open it in the processing hook of NestJS | There is one hook per server, which the application may want, and it does not see the answer, so it cannot add `x-correlation-id` |
| `inheritAppConfig` | It also gives gRPC the filters and interceptors written for HTTP. Without it, a method is open that the application believes closed |
| `HealthImplementation` of `grpc-health-check` | It only answers a status that it was given before, so something would have to keep it up to date |
| Leave the shutdown to NestJS | It closes a microservice after `onModuleDestroy`, when what the calls use may be gone |
| ConnectRPC | It also serves the browser, but only other services call this API, and NestJS already supports gRPC |
| An application of its own for gRPC | It can be scaled apart, but it repeats the whole composition. With the same modules, a project can still do it later |

## Consequences

- To share only the guards and pipes, `connectGrpc` reads the private `applicationConfig` of the microservice and replaces four of its methods. An update of NestJS can break it. The tests of the guards and pipes would show it.
- The HTTP server closes only after the calls have drained, so a shutdown can take up to `gracePeriod` more. A stream that never ends always uses all of it.
- A shutdown needs `connectGrpc` to have an HTTP adapter: it serves hybrid applications only.
- `startAllMicroservices()` starts the modules, which plain NestJS leaves for `listen()`. What configures HTTP between both, a global guard too, has no effect on the routes. The README warns about it. The other way round, the calls would reach modules that have not started.
- `Watch` tells a change up to 5 seconds late.
- A guard of the application must handle `context.getType() === 'rpc'`.
- The interceptor drops the `cookie` of the metadata from the request that it opens, so nothing in the kit reads a cookie in gRPC. `@Ctx()` still gives it.
- grpc-js answers an unknown method before any interceptor, so it is neither limited nor measured.
