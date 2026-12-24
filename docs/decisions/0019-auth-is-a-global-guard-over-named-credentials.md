---
title: "ADR-0019: /auth is a global guard over named credentials"
owner: JSisques
sources:
  - src/auth/**
  - src/context/request-message.ts
verified: 6ac5fdf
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
| Default | Every route needs a credential, unless it is `@Public()` |
| Permissions | `@RequirePermissions` asks the `IAuthorizer` that the application provides under `AUTHORIZER` |
| Which credential was used | `currentPrincipal()` returns it, in routes, handlers and MCP tools |
| `/mcp` | Keeps its own `AUTHENTICATOR` (ADR-0013). Its principal has the credential `mcp` |

## Context

Atalaya signs in with GitHub. It has the session of the web and a token for the MCP, and each writes to GitHub with a different identity ([#8](https://github.com/JSisques/nestjs-kit/issues/8)).

| Alternative | Why not |
|---|---|
| Ship a JWT authenticator | The only application that needs the module does not use it, and its claims would be those of one product |
| A guard that each controller adds | A forgotten decorator would leave a route open, with nothing to show it |
| Authenticate `/mcp` with the guard too | `/mcp` works without `/auth`, and it must not accept the cookie of the web: a page could then call its tools |
| Add the credential to the execution context | ddd-kit owns it, and it travels to the outbox with `userId` and `tenantId` only |
| Try the next credential when one is rejected | A request could run as another user than the one of its session |

## Consequences

- Global guards also run for GraphQL resolvers and the messages of WebSocket gateways, where this one fails unless they are `@Public()`. `/graphql` needs its own decision.
- NestJS runs no global guard in a microservice added with `connectMicroservice`, unless it has `inheritAppConfig`: `/auth` does not protect it.
- The kit does not protect the cookie against CSRF: its attributes belong to the application.
- A message that comes from the outbox or a broker has no credential. If its handler needs it, put it in the message.
- `/context` holds the principal in its own `AsyncLocalStorage`, because a guard cannot wrap the handler that runs after it.
