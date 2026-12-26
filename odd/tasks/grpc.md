# gRPC module

`/grpc` connects a gRPC microservice with the context, errors and health of the kit. Issue #84, branch `feat/grpc`.
One pull request. Checks: test-first with `pnpm vitest run src/grpc`, then `pnpm check`.

## Specs

Quoted from issue #84:

- S1: "A call and its commands, queries, events and logs share the correlation id of the metadata, or a new one if it brings none". "answers with `x-correlation-id` in the metadata"
- S2: "Two calls at the same time never mix their contexts, also in a stream". "Server, client and both ways. The context lasts as long as the call"
- S3: "An exception gives the code of the table of ddd-kit, with the code of the kit and the `errors` of an `InvalidRequestException`"
- S4: "An `INTERNAL` error is logged once with its correlation id, and the client sees nothing internal"
- S5: "An error in the middle of a stream ends it with the same codes"
- S6: "The health service says `NOT_SERVING` when an indicator fails and when the application is closing, and it does not need credentials". "from the same indicators as `/health/ready`"
- S7: "Reflection answers only when it is on"
- S8: "If the client cancels a stream or its deadline passes, the handler stops"
- S9: "On SIGTERM, the calls in progress finish, up to a limit of time"
- S10: "The HTTP side behaves as before, on Express and on Fastify, and an application without gRPC installs nothing new"
- S11: "The README and `docs/features/` document it, with an example of a client in a test"
- S12: "The context has to be open **before the guards run**, because authentication writes the user in it."
- S13: "A hybrid application does not give its global guards, filters and interceptors to the microservice unless it is connected with `inheritAppConfig`. With it, the ones written only for HTTP also receive the gRPC calls."
- S14: the API: `connectGrpc(app, { url: '0.0.0.0:50051', package: 'notes.v1', protoPath: [/* … */], reflection: false })`, then `await app.startAllMicroservices()` and `await app.listen(port)`.
- S15: "`@nestjs/microservices`, `@grpc/grpc-js` and `@grpc/proto-loader` as optional peers"

Out of scope: a client module, and authentication, limits, metrics and traces (#85).

## Design

- **Context.** A server interceptor of grpc-js opens it and runs every event of the call inside, so it is there before the guards. It adds `x-correlation-id` to the response metadata, or to the trailers of a call that fails before answering: sending the headers first would stop the retries of the client. The `emit` of the call is bound to its context, for messages that arrive after a pause.
- **Strategy.** `KitGrpcServer` extends `ServerGrpc`, connected with `deferInitialization`.
- **Global enhancers.** The guards and pipes of the application apply, read live from its `ApplicationConfig`, also those of request scope. Leaving the guards out would open in gRPC what is closed in HTTP. The filters and interceptors do not: they are the ones written for HTTP. Until #85, `AuthGuard` rejects every method that is not `@Public()`.
- **Errors.** One global filter on the microservice only.
- **Health.** Own handlers over the service definition of `grpc-health-check`: its `HealthImplementation` only answers a stored status. `Check` runs the readiness of `HealthModule`; `Watch` polls while someone watches. Without `HealthModule` there is no health service, as in HTTP.
- **Startup.** `startAllMicroservices()` comes before `listen()`, so the strategy calls `app.init()` before it opens the port: the hooks of the modules have run when the first call arrives.
- **Shutdown.** NestJS closes the microservices after `onModuleDestroy`, when the resources of the calls may be gone. The calls drain in `beforeClose` of the HTTP adapter instead, where `HealthModule` already notices the shutdown.

## Tasks

- [x] T1 (S1-S10, S12-S15) Module, tests, exports, peers, `src/cqrs/imports.spec.ts`. Inline. Risk: items 2 (guards) and 4 (concurrency).
- [x] T2 (S11) README, ADR-0024, `docs/features/grpc/`, index, errors, threat model, glossary, c4, roadmap. Inline.

## Log

- L1 (user, verbatim): "En su propio worktree tenemos que hacer la 84"
- L2: ddd-kit 0.8.0, published on 2026-12-26, closes the issue that blocked this one. Already the peer of the kit.
- L3 (T1 evidence): `src/grpc` 164 tests, on Express and Fastify, with a real client. The code was written before its tests, so each piece was disabled to see them fail: context interceptor 70, error filter 94, shared guards and pipes 12, drain in `beforeClose` 6, `app.init` 4, `emit` binding 2, `health.close` 2. `pnpm check` passes, 1473 tests.
- L4: with `AuthModule` and before #85, a method that is not `@Public()` answers `INTERNAL` and is logged, because `AuthGuard` throws a plain `Error` outside HTTP and GraphQL. It does not run. Left for #85, which changes that guard.
- L5 (defect, found by running an example of the README): `app.get()` of a provider that does not exist ends the process, unless the application sets `abortOnError: false`, as the fixture did. So did an application without `HealthModule` at startup, and any failing call without `HttpErrorsModule` or `LoggingModule`. RED with the default of NestJS, then fixed: the module reads its optional providers from `ModuleRef`. The tests now use the default.
- L6 (T2 evidence): the client of the README ran against the module with the defaults of NestJS. 275 relative links checked. Found on the way: NestJS completes the requests of a cancelled client stream instead of failing them. It is its behavior, and the README warns about it.
- L7 (independent verifier, on 88e4191): no way around the guards (3,120 calls), no mixed context (24 setups of 200 calls), no crash, and a real SIGTERM drains. Fixed with tests that failed before: two `connectGrpc` ran the hooks twice (Fastify did not start), a `null` or unserializable answer was not logged, `RpcException` over the error of another service sent its text, `RpcException(null)` broke the filter and a list of messages was lost, a `Watch` that starts while closing held the shutdown, and the port of an application closed while starting stayed open.
- L8 (decision): `startAllMicroservices()` starts the modules, so what configures HTTP between it and `listen()` has no effect on the routes. Kept, with a warning in the README and ADR-0024: the alternative serves calls with modules that have not started.
- L9 (review): the native review stayed incomplete. The risk lens was captured, resilience and reliability were not: the reliability reviewer passed its 120 s limit twice. The owner chose to open the pull request without it.
