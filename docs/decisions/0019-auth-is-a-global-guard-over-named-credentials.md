---
title: "ADR-0019: /auth is a global guard over named credentials"
owner: JSisques
sources:
  - src/auth/**
  - src/context/request-message.ts
verified: c285564
status: current
---

# ADR-0019: `/auth` is a global guard over named credentials

- **Status:** Accepted
- **Date:** 2026-12-24

## Decision

| What | Decision |
|---|---|
| Credentials | The application names them and provides one `IAuthenticator` for each. The kit ships none, not even for JWT |
| Where they travel | In a cookie, or as the bearer token |
| Default | Every route and GraphQL resolver needs a credential, unless it is `@Public()` |
| Permissions | `@RequirePermissions` asks the `IAuthorizer` that the application provides under `AUTHORIZER` |
| Which credential was used | `currentPrincipal()` returns it, in routes, handlers and MCP tools |
| GraphQL: how often | The credential is authenticated once per request, and the permissions are checked in each field |
| GraphQL: what fails | Only the field without a valid credential or a permission |
| GraphQL: what the client sees | 200, with `UNAUTHORIZED` and 401 or `FORBIDDEN` and 403 in `extensions`, and no `WWW-Authenticate` |
| GraphQL: fields of an object | `GraphqlModule` does not start if one has `@RequirePermissions` and NestJS would not run its guards |
| `/mcp` | Keeps its own `AUTHENTICATOR` (ADR-0013). Its principal has the credential `mcp`. It checks `@RequirePermissions` itself, with the same `AUTHORIZER` |
| `/trpc` | Each procedure calls this guard, which authenticates once per request ([ADR-0023](0023-trpc-routers-are-listed-providers-behind-the-auth-guard.md)) |
| `/grpc` | The guard authenticates each call once, when it opens, with the bearer token of its metadata. No cookie is read: they are for browsers, which do not call gRPC. The errors are `UNAUTHENTICATED` and `PERMISSION_DENIED` ([ADR-0024](0024-grpc-extends-the-transport-of-nestjs-and-shares-only-guards-and-pipes.md)) |

## Context

Atalaya signs in with GitHub. It has the session of the web and a token for the MCP, and each writes to GitHub with a different identity ([#8](https://github.com/JSisques/nestjs-kit/issues/8)).

| Alternative | Why not |
|---|---|
| Ship a JWT authenticator | The only application that needs the module does not use it, and its claims would be those of one product |
| A guard that each controller adds | A forgotten decorator would leave a route open, with nothing to show it |
| Authenticate `/mcp` with the guard too | `/mcp` works without `/auth`, and it must not accept the cookie of the web: a page could then call its tools |
| Add the credential to the execution context | ddd-kit owns it, and it travels to the outbox with `userId` and `tenantId` only |
| Try the next credential when one is rejected | A request could run as another user than the one of its session |

GraphQL runs the guard once per field, in parallel, for one HTTP request ([#52](https://github.com/JSisques/nestjs-kit/issues/52)).

| Alternative | Why not |
|---|---|
| Authenticate once per field | Twenty aliases would be twenty calls to the `IAuthenticator`, all with the same credential |
| Reject the whole operation when one field fails | It has to be read before it runs, in a plugin of Apollo that knows the guard. An error per field is what GraphQL clients expect |
| The code `UNAUTHENTICATED` of Apollo | The same 401 would have one code in a route and another in a resolver |
| Send `WWW-Authenticate` | The answer is a 200, and `extensions` already says it |
| Always run the guards of the fields | They run for each item of a list, and the fields of a public query would need a credential |
| Only document that the guards of the fields are off | A permission would be ignored with nothing to show it |

## Consequences

- Global guards also run for the messages of WebSocket gateways, where this one fails unless they are `@Public()`.
- In GraphQL the guard reads the request that `ContextModule` opened, not the context that the application builds, which could keep the request of another user. So `/auth` loads no GraphQL library.
- The fields of one GraphQL request share its principal, so a `@Public()` one may see it, depending on which runs first.
- NestJS runs no global guard in a microservice added with `connectMicroservice`, unless it has `inheritAppConfig`: `/auth` does not protect it.
- The kit does not protect the cookie against CSRF: its attributes belong to the application.
- A message that comes from the outbox or a broker has no credential. If its handler needs it, put it in the message.
- `/context` holds the principal in its own `AsyncLocalStorage`, because a guard cannot wrap the handler that runs after it.
