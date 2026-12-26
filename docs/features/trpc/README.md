---
title: tRPC
owner: JSisques
sources:
  - src/trpc/**
  - src/auth/auth.guard.ts
  - src/context/request-message.ts
  - src/http/error-statuses.ts
  - src/shared/client-address.ts
  - src/shared/describe-http-error.ts
  - src/shared/find-provider.ts
  - src/shared/public.decorator.ts
  - src/shared/tracing.ts
verified: dd35feb
status: current
---

# tRPC

`TrpcModule` serves tRPC routers that are providers of NestJS, with the context, the errors, the authentication and the limits of the kit ([ADR-0023](../../decisions/0023-trpc-routers-are-listed-providers-behind-the-auth-guard.md)). For usage, options and the frontend, see [`/trpc` in the README](../../../README.md#trpc).

## Components (C4 level 3)

```mermaid
flowchart LR
    client["tRPC client"]
    subgraph kit["/trpc"]
        controller["TrpcController"]
        endpoint["TrpcEndpoint"]
        trpc["trpc and<br/>requirePermissions"]
        subscriptions["Subscriptions"]
        errors["formatError"]
    end
    server["resolveResponse<br/>of @trpc/server"]
    guard["AuthGuard of /auth"]
    routers["Routers of the application"]
    client -->|"GET and POST /trpc/*"| controller
    controller -->|"Hands the request to"| endpoint
    endpoint -->|"Answers with"| server
    server -->|"Runs the procedures of"| routers
    routers -->|"Are built with"| trpc
    trpc -->|"Authenticates and authorizes with"| guard
    trpc -->|"Counts a subscription in"| subscriptions
    server -->|"Formats every error with"| errors
```

| Component | Responsibility | Code |
|---|---|---|
| `TrpcModule` | Checks the limits and builds the controller for the configured path | `src/trpc/trpc.module.ts` |
| `trpcController`, `adaptToFastify` | The routes, and what Fastify needs of them | `src/trpc/trpc.controller.ts` |
| `TrpcEndpoint` | Finds and checks the routers at startup, translates between NestJS and tRPC, and logs unexpected failures | `src/trpc/trpc-endpoint.ts` |
| `trpc`, `requirePermissions` | The builders of the application, with the middlewares of the kit inside | `src/trpc/trpc.ts` |
| `Subscriptions` | Counts the open subscriptions of each client, and ends them | `src/trpc/subscriptions.ts` |
| `formatError` | Gives each error its code and status, and hides the internals | `src/trpc/format-error.ts` |

## Flow of a subscription

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant E as TrpcEndpoint
    participant G as AuthGuard
    participant S as Subscriptions
    participant P as Generator
    C->>E: GET /trpc/notes.changes
    E->>G: authorizeRequest
    E->>S: open, by user or IP address
    alt rejected, over the limit, or shutting down
        E-->>C: 200, and an event with the error (401, 403, 429 or 503)
    else
        S-->>E: counted
        loop until it ends
            P-->>C: event, or a ping after 15 seconds without one
        end
        alt the client leaves
            C--xE: close
        else maxSubscriptionMs, or the application shuts down
            S->>E: abort
            E-->>C: the stream ends, and the client reconnects
        end
        E->>P: abort signal, then return
        S->>S: release
    end
```

## Design notes

- **`trpc` is one constant for the process, and its context is that of the application.** The formatter reads the statuses from the `ctx` of the request, so two applications in one process do not share them. An error before there is a `ctx`, such as a batch that is too long, belongs to tRPC and needs no status of the application.
- **A procedure of another `initTRPC` does not start.** It compiles, and would run without authentication. The module looks for its own middleware in every procedure, through `_def.middlewares`, which the types of tRPC leave out. A lazy router cannot be checked, so it does not start either. Nor does one with `errors()`, whose shape would go out instead of that of the kit, with the message of a 5xx.
- **The controller is `@Public()`.** The guard would reject a whole batch for one private procedure. Each procedure calls `AuthGuard.authorizeRequest`, which shares with GraphQL the one authentication of each request.
- **Permissions are a middleware, not `meta`.** tRPC replaces a key of `meta` that is set twice, so a permission of a base procedure would be dropped in silence.
- **The route is a wildcard.** Fastify limits a `:path` to 100 characters, and a batch joins the names of its procedures. Express needs a name for the wildcard and Fastify rejects it, so the path of the routes is rewritten for Fastify before they are registered. The metrics see the template, never the names or the input.
- **The body is serialized again.** tRPC reads a web `Request`, and NestJS has already parsed the body.
- **Forms are refused.** tRPC takes `multipart/form-data` and binary bodies, which NestJS does not parse. A form of another site can also send the first one with the cookie, without a preflight.
- **An empty JSON body on Fastify.** The client of tRPC sends `Content-Type: application/json` and no body for a mutation without input, and Fastify answers 400. A hook on that route takes the header away, and the endpoint puts it back.
- **`Vary` is appended.** CORS writes its own.
- **The signal of the request ends a subscription.** It is aborted when the response closes, when the time is up, and when the application shuts down. tRPC then ends the stream without its `return` event, so the client reconnects instead of taking it as finished. A client that has stopped reading never takes that end, so after one second its response is destroyed.
- **The 429 of `maxSubscriptions` has the JSON-RPC code of a 503.** The client of tRPC reads that number to know whether to try again, and stops with that of a 429. A client that comes back while its dead connection still holds the last place would stay without its subscription. The rest of the error says 429.
- **The ping does not find a client that vanished.** Its writes only fail once TCP gives up. With the defaults of Linux that took 16 minutes in a test, more than the default of `maxSubscriptionMs`, which is what frees the place. The client does find it: the kit sends it `reconnectAfterInactivityMs`, three pings long.
- **The connection of a subscription is not reused** (`shouldKeepAlive`). Once idle, it would hold the shutdown.
- **The limit is checked after the procedure returns its generator**, when the user is known. The code of the generator has not started.
- **The log dedupes by error.** tRPC reports twice the error of a subscription that fails to open.
- **Two errors from 500 on are not logged.** One is the `AbortError` of a call whose signal is already aborted, because its client has left. With the client still there, such as in a timeout of the procedure, it is logged. The other is the 503 of a subscription refused during the shutdown, which has a class of its own: the `ServiceUnavailableException` of a procedure is logged.

## Depends on / used by

- Uses: ddd-kit (`application`, `infrastructure`, `transport`, `trpc`), `@trpc/server`, the guard of [auth](../auth/README.md) if it is imported, the principal and the request of [context](../context/README.md), the statuses of [http](../http/README.md) if it is imported, and the `LOGGER` token of [logging](../logging/README.md). It does not load pino.
- Used by: tRPC clients.

## See also

[Error catalog](../../operations/errors.md) · [Threat model](../../security/threat-model.md)
