---
title: "ADR-0013: MCP has no sessions, and authenticates each request"
owner: JSisques
sources:
  - src/mcp/**
verified: c285564
status: current
---

# ADR-0013: MCP has no sessions, and authenticates each request

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

| What | Decision |
|---|---|
| Transport | Streamable HTTP without sessions, answered with JSON |
| Authentication | Each request carries a bearer token, which the `IAuthenticator` of ddd-kit resolves. The application provides it under `AUTHENTICATOR` |
| No authenticator | The application does not start, unless it sets `allowAnonymous` |
| Permissions | `@RequirePermissions` on a tool asks the `IAuthorizer` under `AUTHORIZER`, as in `/auth`. The application does not start if a tool asks for permissions and there is none |
| `tools/list` | Shows every tool, also those that the user cannot call |
| `Origin` | Rejected unless `allowedOrigins` lists it |
| SDK | `@modelcontextprotocol/sdk` 1.x, an optional peer |

## Context

`McpToolRegistry` takes a request and gives a result. It has no way to send a notification, which is what a session is for. A session lives in the memory of one instance, so it needs sticky balancing, an expiry, and a check that nobody uses the session of another user.

A tool runs commands. If a missing authenticator meant anonymous access, forgetting it would open them to anyone who knows the URL, with nothing to show it.

`IAuthenticator` already exists in ddd-kit and is the port that `/auth` ([#8](https://github.com/JSisques/nestjs-kit/issues/8)) will use, so this module does not wait for it. The alternative, a guard of the application, could not fill the execution context of the handler that runs after it when this was decided. Since [ADR-0017](0017-the-application-sets-the-principal-of-a-request.md) it can.

The MCP specification asks a server to check `Origin`, because a web page can reach a server in the network of its visitor through DNS rebinding.

The permissions came later ([#75](https://github.com/JSisques/nestjs-kit/issues/75)): `@RequirePermissions` compiled on a tool, and nothing read it.

| Alternative | Why not |
|---|---|
| Check permissions in the handlers | Each application would write it, and the decorator would still be ignored |
| Only refuse to start with `@RequirePermissions` on a tool | Tools need permissions too |
| Hide in `tools/list` the tools that the user cannot call | Each list would ask the `IAuthorizer` for every permission, and fail with it. GraphQL shows its whole schema too |

## Consequences

- Any instance answers any request, and a restart loses nothing.
- There are no notifications, progress or resumable streams. Adding sessions later is a new option.
- Clients that find their login through OAuth metadata (RFC 9728) need a token in their configuration.
- `/mcp` is a controller, unlike the probes (ADR-0010): the prefix, versioning and global guards of the application apply.
