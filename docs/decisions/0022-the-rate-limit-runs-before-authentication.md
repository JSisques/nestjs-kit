---
title: "ADR-0022: One rate limit, before authentication"
owner: JSisques
sources:
  - src/rate-limit/**
  - src/shared/rate-limit.ts
verified: c101ad0
status: current
---

# ADR-0022: One rate limit, before authentication

- **Status:** Accepted
- **Date:** 2026-12-26

## Decision

| What | Decision |
|---|---|
| Where it runs | On the HTTP adapter, at the start of `init`: after CORS, and before the body parser, the middlewares of the modules, the guards, Apollo and `/mcp`. A middleware on both adapters |
| gRPC | In the server interceptor of `/grpc`, before the message of the client is read. The same counts as HTTP, by the address of the connection or `key` ([#85](https://github.com/JSisques/nestjs-kit/issues/85)) |
| Rejection | An `HttpException` of 429 with `Retry-After`, answered by the exception filters of the application. In gRPC, `RESOURCE_EXHAUSTED` with `retry-after` in the trailers |
| Client | The IP address of the adapter, or what `key` of the application returns. One limit, and none after authentication |
| Count | A fixed window. A decorated route has its own; every other request shares the general one |
| Routes | `@RateLimit` and `@SkipRateLimit`, on methods of controllers. `/health` and `/metrics` are skipped, and so are the health and the reflection of gRPC |
| Storage | Memory, or Redis with the connection options of the application. While Redis is down, memory |

## Context

`@nestjs/throttler` is a guard. It runs once per root field in GraphQL, reads the request from the HTTP context, rejects inside Apollo, which answers no 429 with Problem Details, and does not count what another guard rejects first. A limit on the adapter counts each request once, whatever the transport, and also the requests with an invalid credential.

Rejecting a request when Redis is down would turn an outage of Redis into one of the application. Accepting everything would remove the protection when it may be needed. Counting in memory keeps each instance limited.

For gRPC a guard would be simpler, but NestJS runs it once the message has been read.

## Consequences

- In gRPC the address is that of the connection, also behind a proxy that the HTTP side trusts. Reading `x-forwarded-for` would need a list of trusted proxies of its own.
- The limit cannot use the principal of `/auth`: nobody is authenticated yet. A `key` that reads a credential must verify it, or a client avoids the limit. An address with too many invalid credentials is refused before the next one is verified. It locks out, until the window ends, the users that share the address: the price of not letting it guess.
- The decorators have no effect on GraphQL resolvers or MCP tools: all of `/graphql` and `/mcp` shares the general count.
- On Express, the versions of one path by header or media type, and its hosts, share all their limits.
- While Redis is down, a client can send up to the limit to each instance.
- A fixed window lets a client send up to twice the limit around the end of a window.
- The memory holds up to 100 000 counts. Over that the oldest is dropped, and its client starts again.
