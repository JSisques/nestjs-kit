# gRPC in the auth, rate limit, metrics and tracing modules

The protection and the measures of the kit also cover gRPC. Issue #85, branch `feat/grpc-protection`, on top of #93, merged on 2026-12-26.
One pull request. Checks: test-first with `pnpm vitest run src/grpc`, then `pnpm check`.

## Specs

Quoted from issue #85:

- S1: "Without credentials, or with one that is not valid, a private method answers `UNAUTHENTICATED`. Without its permission, `PERMISSION_DENIED`. In both cases, before the handler runs". "The cookies are only for browsers and do not apply. `@Public()` and `@RequirePermissions()` work the same"
- S2: "The handler and the buses see the user and the tenant of the token, and not those that the client writes in other metadata"
- S3: "The credential of a stream is checked once, when it opens"
- S4: "Over the limit, the client gets `RESOURCE_EXHAUSTED` and knows how long to wait"
- S5: "A client that uses HTTP and gRPC has one count, in memory and in Redis"
- S6: "The metrics have no ids, tokens or messages in their labels, and a method that does not exist does not add one label per name". "Calls and duration by service, method and code, with the names of the semantic conventions of OpenTelemetry for RPC"
- S7: "One call gives one trace with its command and its queries". "Check that the public instrumentation of `@grpc/grpc-js` gives the span and that the buses hang from it. If it does, it is only documentation"
- S8: "HTTP, GraphQL and MCP behave as before: their current tests pass without changes"
- S9: "The README says how each module works with gRPC"
- S10: "Health and reflection are never limited, and they do not need credentials."

## Design

- **Auth.** `AuthGuard` already runs for gRPC. It takes the headers from the `RequestMessage` that `openContext` opens, which leaves the cookies out.
- **Rate limit.** In the interceptor of grpc-js that opens the context, not in a guard: before the message of the client is read, as HTTP does before the body parser. The counter and the keys are those of `RateLimitModule`.
- **Metrics.** Measured in the same interceptor, which sees the final status. `MetricsModule` provides the recorder under a token, so `/grpc` does not load OpenTelemetry.
- **Mutual TLS:** out, as the issue proposes. The application passes its `credentials`.
- **Streams per connection:** `grpc.max_concurrent_streams` with a default, no new option.

## Tasks

- [x] T1 (S1-S3, S8, S10) Authentication. Inline. Risk: item 2.
- [x] T2 (S4, S5, S8, S10) Rate limit and streams per connection. Inline. Risk: item 2.
- [x] T3 (S6, S8) Metrics. Inline.
- [x] T4 (S7) Check and test the traces. Inline.
- [x] T5 (S9) README, ADRs, features, errors, threat model. Inline.

## Log

- L1 (user, verbatim): "En su propio worktree tenemos que hacer la 85"
- L2 (user): #84 is in another session; wait for it. Its pull request, #93, opened on 2026-12-26.
- L3 (T1 evidence): RED 16 of 18 before the change of `AuthGuard`, on Express and Fastify, then green. The cookie header is dropped in `openContext`, so neither `AuthGuard` nor the `key` of the limit reads one. The test of #84 that pinned the closed methods is removed: this replaces it.
- L4 (T2 evidence): RED 20 of 20 on Express and Fastify, then green. One count with HTTP in memory and, against a real Redis, with another application. The wait goes in `retry-after`, in seconds, as in HTTP. `/grpc` finds the limiter and the recorder by token: importing the module made `/grpc` reach `ioredis`, and `src/cqrs/imports.spec.ts` caught it.
- L5 (T3 evidence): RED 8 of 10, then green. grpc-js answers `UNIMPLEMENTED` to an unknown method before its interceptors, so it is neither measured nor counted.
- L6 (decision): 100 streams per connection, the least that HTTP/2 recommends. grpc-js has no limit, and the rate limit counts a stream only when it opens. `channelOptions` changes it.
- L7 (T4 evidence): the public instrumentation gives the span, and the buses hang from it. In a real ES module process it does so only with the loader hook of OpenTelemetry: without it there is no span and no error. So S7 is documentation and a test, `src/tracing/tracing.grpc.spec.ts`, which fails without the instrumentation or without `TracingModule`. Two gaps of the instrumentation are in the README: no span for a call whose deadline passes, and status 0 for a cancelled stream.
- L8 (independent verifier): no way around the credentials or the permissions in any kind of method, no mixed principals (15 users on one connection), and one metric per call. Two defects of the limit, fixed with tests that failed before: the decorators had no effect on a method named in camelCase, which NestJS accepts, and an error whose text cannot be encoded left the call open and an unhandled rejection.
- L9 (review): the native review stayed incomplete. The risk lens was captured; resilience and reliability were not, because the reliability reviewer passed its 120 s limit. The owner chose to open the pull request without it.
