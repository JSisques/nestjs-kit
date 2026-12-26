---
title: Auth
owner: JSisques
sources:
  - src/auth/**
  - src/context/request-message.ts
  - src/shared/authenticate.ts
  - src/shared/bearer-token.ts
  - src/shared/find-provider.ts
  - src/shared/permissions.ts
  - src/shared/public.decorator.ts
verified: 133a561
status: current
---

# Auth

`AuthModule` asks each route, GraphQL resolver and gRPC method for a credential and for the permissions that it declares ([ADR-0019](../../decisions/0019-auth-is-a-global-guard-over-named-credentials.md)). For usage and options, see [`/auth` in the README](../../../README.md#auth).

## Components (C4 level 3)

```mermaid
flowchart LR
    client["Client"]
    subgraph kit["/auth"]
        guard["AuthGuard"]
        decorators["Public<br/>RequirePermissions"]
        current["currentPrincipal<br/>CurrentPrincipal"]
    end
    context["setPrincipal<br/>of /context"]
    authenticators["One IAuthenticator<br/>per credential"]
    authorizer["AUTHORIZER<br/>of the application"]
    routes["Routes, resolvers<br/>and handlers"]
    client -->|"Sends a cookie or a token to"| guard
    guard -->|"Reads the marks of"| decorators
    guard -->|"Resolves the credential with"| authenticators
    guard -->|"Gives the user and credential to"| context
    guard -->|"Asks for each permission"| authorizer
    guard -->|"Lets the request into"| routes
    routes -->|"Ask who runs them"| current
    current -->|"Reads"| context
```

| Component | Responsibility | Code |
|---|---|---|
| `AuthModule` | Registers the guard for the whole application | `src/auth/auth.module.ts` |
| `AuthGuard` | Finds the credential, authenticates it and checks the permissions | `src/auth/auth.guard.ts` |
| `Public`, `RequirePermissions` | Mark a route, a resolver or their class | `src/shared/public.decorator.ts`, `src/auth/decorators.ts` |
| `currentPrincipal`, `CurrentPrincipal` | Return the user and the credential | `src/context/request-message.ts`, `src/auth/decorators.ts` |
| `authenticate` | Rejects a principal without a user; shared with `/mcp` | `src/shared/authenticate.ts` |

## Flow of a request

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant G as AuthGuard
    participant A as IAuthenticator
    participant Z as IAuthorizer
    participant R as Route
    C->>G: Request
    alt the route is public and needs no permission
        G->>R: Without a principal
    else no credential
        G-->>C: 401
    else
        G->>A: authenticate(first credential present)
        alt rejected
            A-->>G: UnauthenticatedException
            G-->>C: 401
        else accepted
            A-->>G: userId and tenantId
            G->>G: setPrincipal, with the name of the credential
            loop each permission of the controller and the route
                G->>Z: can(userId, tenantId, permission)
            end
            alt one is missing
                G-->>C: 403
            else
                G->>R: With the principal
            end
        end
    end
```

Any other failure of the authenticator or the authorizer goes to the exception filter of the application.

In GraphQL the flow is the same for each field. Those of one request share the call to the `IAuthenticator`, and a 401 or a 403 is an error of the field in a 200. A call of [tRPC](../trpc/README.md) does the same through `authorizeRequest`. In [gRPC](../grpc/README.md) it runs once per call, when it opens, and a rejection ends it with `UNAUTHENTICATED` or `PERMISSION_DENIED`.

## Design notes

- **`@Public()` lives in `src/shared`.** `/mcp` uses it on its controller, so that the guard leaves it alone, without importing `/auth`.
- **`currentPrincipal()` compares the user with the execution context.** A message that runs as someone else gets `undefined`, not the credential of the request.
- **Stacked `@RequirePermissions` add up.** `SetMetadata` would keep only the top one and drop a permission in silence.
- **GraphQL shares the promise of the principal, not its result.** The fields run in parallel, so the second one comes before the first is authenticated. A `WeakMap` with the request as key forgets it with the request.
- **In GraphQL the request is the one that `ContextModule` opened.** The `context` of GraphQL belongs to the application: if it kept the request of another user, the guard would let the next one in as them.
- **In gRPC the request is also that one**, with the metadata as headers and without cookies, which `openContext` leaves out. A microservice that is not of `connectGrpc` has none, so the guard rejects it.
- **The 401 and the 403 are exceptions of NestJS.** The application gets the right status also without `HttpErrorsModule`.

## Depends on / used by

- Uses: ddd-kit (`application`, `transport`) and [context](../context/README.md). It loads no optional library.
- Used by: the application, and [trpc](../trpc/README.md), whose procedures call `AuthGuard.authorizeRequest`.

## See also

[MCP](../mcp/README.md) · [Threat model](../../security/threat-model.md)
