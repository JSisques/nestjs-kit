# tRPC module

`/trpc` serves tRPC 11 routers that are NestJS providers. Issue #83.
One pull request. Checks: test-first with `pnpm vitest run src/trpc`, then `pnpm check`.

## Specs

Quoted from issue #83 and the owner's answers:

- S1: "A router receives its dependencies from NestJS, and the type of the client comes from `AppRouter`, with a type test"
- S2: "It works on Express and on Fastify, with the body parser that NestJS adds"
- S3: "Commands and queries sent by a procedure have the correlation id of the request, and the response has `x-correlation-id`"
- S4: "An exception gives the same code and status as in REST and GraphQL"
- S5: "A 5xx is logged once with its correlation id and shows nothing internal, whatever `NODE_ENV` is"
- S6: "With `AuthModule`, a procedure without credentials answers 401 and one without its permission answers 403, before it runs". "A procedure is private unless it says it is public".
- S7: "Without `AuthModule`, the module does not start unless it has `allowAnonymous`, as `McpModule`"
- S8: "In a batch, a call that is rejected does not stop the others, and the credential is verified once"
- S9: "A batch over `maxBatchSize` runs no procedure. A value that is not a positive integer stops the application at startup"
- S10: "`RateLimitModule` and `MetricsModule` cover the endpoint without extra configuration, and the metrics have no input in their labels"
- S11: "A subscription keeps its context while it is open, stops its generator when the client leaves, and does not block the shutdown". "Over SSE, with an async generator".
- S12: "A router that no module provides stops the application at startup with its name"
- S13: "The README and `docs/features/` document it, with what the frontend needs"
- S14: "`AuthGuard` and `McpEndpoint` each have their own way to authenticate a request. This one should reuse one of them, not add a third."
- S15: Traces: "One request already has its span; the name of the procedure goes with it"
- S16 (owner's answer, open subscriptions per client): "Opción obligatoria maxSubscriptions": "Límite por usuario, o por IP si es anónimo, en cada instancia. Al superarlo responde 429. Obligatoria, como maxBatchSize."
- S17 (owner's answer, token that expires): "Duración máxima configurable": "El servidor cierra la conexión al cumplirse el plazo y el cliente reconecta, lo que vuelve a autenticar."

- S18: "`const routers = { notes: NoteRouter }; export type AppRouter = TrpcRouterOf<typeof routers>;`", "the routers are listed in one object and not discovered with a decorator". So the client calls `client.notes.create`.

The API of the issue is the target: `TrpcModule.forRoot({ routers, maxBatchSize: 10 })`, `type AppRouter = TrpcRouterOf<typeof routers>`, `readonly router = trpc.router({ create: trpc.procedure.input(schema).mutation(...) })` in an `@Injectable()` class.

## Design

- **Options.** `routers`, `maxBatchSize`, `maxSubscriptions` (both required, positive safe integers), `maxSubscriptionMs?` (15 minutes by default; positive integer up to 2 147 483 647, over which `setTimeout` fires at once), `path?` (`/trpc`), `allowAnonymous?`. Wrong values throw in `forRoot`.
- **`trpc`** is one constant built with `initTRPC.context<ITrpcContext>().create({ isDev: false, errorFormatter })`: `router`, `mergeRouters`, `middleware`, `procedure` (private) and `publicProcedure`. No stack is ever sent. The formatter reads the `ErrorStatusRegistry` of the application from the `ctx`, so two applications in one process do not share it; without a `ctx` (a request that tRPC rejects before) the default registry is enough.
- **Permissions** are a middleware, `trpc.procedure.use(requirePermissions('notes.write'))`, not `.meta()`: tRPC replaces a key of `meta` when it is set twice, so a permission of a base procedure would be lost in silence. On a `publicProcedure` it still asks for the credential, as `@RequirePermissions` wins over `@Public()`. It needs `AuthModule`: without it, it fails closed (500 with an error that says so).
- **Authentication** reuses `AuthGuard`: the branch of GraphQL, which authenticates the `RequestMessage` of `ContextModule` once per request in a `WeakMap`, becomes a public method that also checks permissions. The module finds `AuthGuard` with `findProvider`. The controller is `@Public()`, so the global guard leaves it alone. With `AuthModule`, `allowAnonymous` has no effect.
- **A procedure that is not built with `trpc`** (another `initTRPC`) would run without authentication, and it compiles. At startup, every procedure of the routers must have a middleware of the kit, or the application does not start, with the path in the error.
- **Startup** (`onModuleInit`): `ContextModule` is required, as in `AuthModule`; each router is found with `findProvider`, or `TrpcModule: no module provides <class>.`
- **Endpoint.** A controller class per `forRoot`, `GET` and `POST` on `*path`: a wildcard, because Fastify limits a `:path` to 100 characters, which a batch exceeds. The route in the metrics is the template. It builds a web `Request` from the parsed body and calls `resolveResponse` of `@trpc/server/http`, and the answer goes through the adapter as a stream (`StreamableFile`), so CORS headers of Fastify are kept. `Vary` is appended, not replaced: CORS writes its own. `Transfer-Encoding` and `Connection` belong to Node.js.
- **Only JSON.** A `POST` with `multipart/form-data` or `application/octet-stream` answers 415: NestJS parses neither, and a form of another site can send the first one with the cookie.
- **Errors.** An `HttpException`, such as those of the guards, goes through `describeHttpError`, as in `formatErrors` of GraphQL. The rest is `trpcErrorFormatter` of ddd-kit. tRPC calls `onError` twice for a subscription that fails to open: the log dedupes by error. Entry: `tRPC call failed` with `error` (what was thrown), `code`, `status`, `path`, `correlationId`. Never the input.
- **Subscriptions.** Counted when the procedure opens, after authentication, by user and tenant of `currentPrincipal()` or by IP (`clientAddress`, which moves to `src/shared`). Released when the response closes, also if the client left before it opened. tRPC answers 200 and sends the error of a subscription as an SSE event, so its 401, 403 and 429 are in `data.httpStatus`.
- **End of a subscription.** One `AbortController` per request, which is the `signal` of the web `Request`: aborted when the response closes, after `maxSubscriptionMs`, and in `beforeApplicationShutdown`. tRPC then ends the stream without its `return` event, so the client reconnects. While shutting down, a new one is refused with 503.
- **Traces.** Each call runs in `runInSpan(<path>)`, of `src/shared/tracing.ts`, and a failed one marks its span. Only procedures that exist get there, so the names are bounded.

## Tasks

- [x] T1 (S1-S12, S14-S18) Module, tests, exports, `src/cqrs/imports.spec.ts`. One writer. Branch `feat/trpc`. Risk: item 2 (authentication and permissions).
- [x] T2 (S13) README, ADR-0023, `docs/features/trpc/`, index, errors, threat model, glossary, c4, roadmap. After T1.

## Log

- L1 (user, verbatim): "Tenemos que hacer esta issue https://github.com/JSisques/nestjs-kit/issues/83"
- L2 (user): from the questionnaire, the answers quoted in S16 and S17.
- L3: the issue was blocked until ddd-kit published `/trpc`. Version 0.8.0 was published on 2026-12-26 with it.
- L4: the first version of T1 took an array of routers and merged them, because S18 was missing here. Corrected before the first commit of the module.
- L5 (T1 evidence): code in dd35feb. RED with no-op stubs, 121 failures; 8 more for S18. GREEN: `pnpm check` passes, 1277 tests. Found on the way: Fastify rejects a named wildcard and an empty JSON body, and an idle SSE connection held the shutdown for 2 s.
- L6 (verification): the independent verifier ran about 45 raw requests on each adapter and found no way around the authentication, the permissions or `maxBatchSize`, and no CSRF. It found five defects, fixed with tests that failed before (`src/trpc/trpc.limits.spec.ts`): a shared `TRPCError` was logged once per process, `errors()` of a procedure sent the message of a 5xx, `concat` counted a subscription twice, a client that does not read outlived `maxSubscriptionMs` and held the shutdown, and the docs said that every error has `data.problem`. Not changed: a query that passes `signal` and is cancelled by the client is logged as a 5xx.
