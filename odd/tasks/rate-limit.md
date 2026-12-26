# Rate limit module

`/rate-limit` limits how many requests a client can send, whatever the transport. Issue #79.
One pull request. Checks: test-first with `pnpm vitest run src/rate-limit`, then `pnpm check`.

## Specs

Quoted from issue #79 and the owner's answers:

- S1: "REST, GraphQL and MCP share the count of a client, and each request counts once"
- S2: "The request over the limit answers 429 with Problem Details and `Retry-After`, and runs no handler, resolver or tool"
- S3: "The client can send requests again when the window ends"
- S4: "The probes and the metrics are never limited"
- S5: "A header that the client writes, such as `X-Forwarded-For`, does not avoid the limit unless the application trusts its proxy"
- S6: "The memory of the counts does not grow without limit"
- S7: "With Redis, two instances share the count"
- S8: "It works on Express and Fastify"
- S9: "An application that does not import it needs no new dependency"
- S10: "The README explains the options, the proxy, and when Redis is needed"
- S11: "A decorator changes the limit of a REST route or skips it."
- S12: "The client is its IP address by default. The application can give another key, such as the user or the tenant."
- S13: When Redis is down: "Contar en memoria": each replica keeps limiting on its own until Redis is back.
- S14: "Un límite antes de autenticar": one limit, before the authentication. No second limit after it.

## Design

- API of the module: `RateLimitModule.forRoot({ limit, windowMs, key?, redis? })`, `@RateLimit({ limit, windowMs })`, `@SkipRateLimit()`. Both decorators are method decorators only.
- Not `@nestjs/throttler`: its guard runs once per root field in GraphQL, reads the request from the HTTP context, rejects inside Apollo (no 429 with Problem Details), and does not count what another guard rejects first.
- **Where it runs.** `HttpAdapterHost.init$` (as `ContextModule`; no adapter in an application context) wraps `adapter.init`, as `HealthModule` wraps `beforeClose`: before the original, it opens the counter and registers the check. So it runs after CORS of `app.enableCors()` (a browser can read the 429, and preflights are not counted), and before the body parser, the guards, Apollo and `/mcp`. A middleware (`adapter.use`) on both. An `onRequest` hook of Fastify would run after the middlewares of the modules.
- **Rejection.** `Retry-After` (whole seconds, rounded up, at least 1), then `next(new HttpException('Too many requests', 429))`: the exception filters of the application answer, so `HttpErrorsModule` writes Problem Details, also for `/graphql` and `/mcp`. Without it, the answer is the 429 of NestJS, as in `/auth`.
- **Rule of a route.** The decorators set metadata `RATE_LIMIT` on the method: `false`, or the limits and an id `Class.method`. NestJS copies the metadata of a method to the function that it registers.
  - Express: walk `router.stack` of the instance; take the first layer with a `route` that serves the method (`route.methods`: `_all`, the method, or `get` for HEAD), whose `match(request.path)` is true, and whose handler has `RATE_LIMIT` or the path metadata of NestJS. Without the last condition, a module middleware, which is a route for Express, would hide the real one.
  - Fastify: NestJS wraps the handler of a path with parameters and loses its metadata, so before the routes are registered (in the wrapped `init`) the rule is merged into the route config metadata (`__fastify_route_config__`) of each decorated controller method, found with `DiscoveryService` and `MetadataScanner`. Merging there, not in the decorator, keeps `@RouteConfig` in any order. The `onRequest` hook of the adapter (`setOnRequestHook`, which keeps the one of the application) tells the middleware which request of Fastify it has, and so its `routeOptions.config`.
  - `/health` and `/metrics` mark their adapter routes as skipped with one helper in `src/shared` that sets both metadata. No path is configured twice.
  - Known limit, documented: on Express, versions of one path by header or media type, and its hosts, share the strictest rule.
- **Count.** Fixed window. A decorated route has its own count, by route path and `Class.method`; every other request shares the general one. The key is a SHA-256 of rule, kind of client (key or IP) and client: bounded in size, and no personal data in Redis.
- **Client.** `request.ip` of the adapter, which reads `X-Forwarded-For` only if the application trusts its proxy (`trust proxy` in Express, `trustProxy` in Fastify). IPv4-mapped IPv6 counts as its IPv4, and IPv6 by its /64, because one client owns a whole /64.
- `key(request, moduleRef)` returns a string, or nothing to count by IP; it can be async. An invalid credential (`UnauthenticatedException`, or `UnauthorizedException` of NestJS) counts as nothing, so it does not avoid the limit; an address with `limit` of them in a window is refused before `key` runs. Any other error is thrown after the request is counted by IP. `moduleRef` is there because the authenticators of an application are providers.
- **Memory.** At most 100 000 counts, in two maps: when the recent one is full, the older one is dropped. No timers.
- **Redis.** `redis` takes connection options, not a client, as `/messaging`; `ioredis` is loaded with a dynamic import only then. One Lua script: `INCR`, `PTTL`, and `PEXPIRE` when there is no expiry. `enableOfflineQueue: false` always, `commandTimeout: 500` by default. The start does not wait for Redis. While the client is not `ready`, or when a command fails, the count is in memory; one `warn` `Redis error` per outage. `disconnect()` in `onApplicationShutdown`.
- `limit` and `windowMs` must be safe integers > 0, in `forRoot` and in the decorator: anything else, such as the `NaN` of a variable that is not set, throws.

## Tasks

- [x] T1 (S1-S14) Module, tests, exports, README, ADR-0022, docs. One writer. Branch `feat/rate-limit`. Risk: item 2 (a guard against abuse).

## Log

- L1 (user, verbatim): "Tenemos que hacer esta issue https://github.com/JSisques/nestjs-kit/issues/79"
- L2 (user): asked for the tradeoffs of both decisions, and then chose "Contar en memoria (recomendada)" for Redis down and "Un límite antes de autenticar (recomendada)" for the limit per user.
- L3 (T1 evidence): RED with no-op stubs, 69 failures in `src/rate-limit`. GREEN: `pnpm check` passes. The review of the parent found that ioredis keeps the commands that time out while Redis is frozen, against S6: `socketTimeout` now drops the connection, with a test that failed before.
- L4 (verification): the independent verifier could not run (rate limit of the account). The parent probed both adapters over raw sockets, with 60 requests: method, HEAD, case, slashes, percent-encoding, absolute URL, `@All`, wildcard skipped routes and IPv6 forms. None avoided the limit of the route that answered. It found that `trustProxy: 1` of the README trusts nobody in Fastify: the README and the tests now use addresses.
- L5 (review): the native review found two faults, now fixed with tests that failed before: on Fastify the middlewares of the modules ran before the limit, and the iterator that `MemoryCounter` kept held the memory of every deleted count.
- L6 (user, verbatim): "Fixea los avisos sin corregir". They are the non-blocking findings of the review. Fixed, with tests that failed before: the guessing of credentials past the limit, the errors of `key` that were not counted, the hosts of one path on Express, and a second `forRoot`. The password of Redis in the log was a false alarm: ioredis 6.2.0, the lowest that the kit accepts, writes `[REDACTED]`; seen against a Redis with a password.
