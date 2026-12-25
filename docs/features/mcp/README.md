---
title: MCP
owner: JSisques
sources:
  - src/mcp/**
  - src/shared/assert-singleton.ts
  - src/shared/authenticate.ts
  - src/shared/bearer-token.ts
  - src/shared/find-provider.ts
  - src/shared/permissions.ts
  - src/shared/public.decorator.ts
  - src/context/request-message.ts
  - src/http/error-statuses.ts
verified: c285564
status: current
---

# MCP

`McpModule` offers commands and queries of the application as tools of an MCP server ([ADR-0013](../../decisions/0013-mcp-has-no-sessions-and-authenticates-each-request.md)). For usage and options, see [`/mcp` in the README](../../../README.md#mcp).

## Components (C4 level 3)

```mermaid
flowchart LR
    client["MCP client"]
    subgraph kit["/mcp"]
        controller["McpController"]
        endpoint["McpEndpoint"]
        tools["ToolServer"]
        registry["McpToolRegistry<br/>of ddd-kit"]
    end
    authenticator["AUTHENTICATOR<br/>of the application"]
    authorizer["AUTHORIZER<br/>of the application"]
    classes["Classes with @McpTool"]
    buses["COMMAND_BUS and QUERY_BUS"]
    client -->|"POST /mcp"| controller
    controller -->|"Hands headers and body to"| endpoint
    endpoint -->|"Resolves the token with"| authenticator
    endpoint -->|"Runs, in the context of the user"| tools
    tools -->|"Calls a tool through"| registry
    tools -->|"Asks for the permissions of the tool to"| authorizer
    registry -->|"Builds the message with"| classes
    registry -->|"Sends the message to"| buses
```

| Component | Responsibility | Code |
|---|---|---|
| `McpModule` | Builds the controller for the configured path | `src/mcp/mcp.module.ts` |
| `BaseMcpController` | Translates between NestJS and the answer of the SDK | `src/mcp/mcp.controller.ts` |
| `McpEndpoint` | Checks the origin and the token, rejects batches, and opens the execution context | `src/mcp/mcp-endpoint.ts` |
| `ToolServer` | Finds the tools, checks their permissions, answers with the SDK and logs unexpected failures | `src/mcp/tool-server.ts` |
| `McpTool` | Marks a tool, and rejects at compile time a class that is not one | `src/mcp/mcp-tool.decorator.ts` |

## Design notes

- **A new `Server` and transport per request.** Without sessions, the SDK does not let requests share them. The registry of tools is built once.
- **The transport of the SDK for web standards.** It takes a `Request` and returns a `Response`, so Express and Fastify share the code, and the answer goes through the adapter as any other.
- **Batches are rejected here, not in the SDK.** The SDK still runs up to 100 messages per request, although the specification removed batches in its 2025-06-18 version.
- **Cancellations have no effect.** Each request has its own `Server`, which knows no other request to cancel.
- **The user is in the execution context, not in an argument.** `runWithMessage` wraps the whole call, so `createMessage` of the tool reads it as well as the handler.
- **The guard of `/auth` leaves the controller alone.** It is `@Public()`, so only the credential of `AUTHENTICATOR` is valid here, and `currentPrincipal()` tells the tools that it is `mcp` ([ADR-0019](../../decisions/0019-auth-is-a-global-guard-over-named-credentials.md)).
- **The permissions are checked in the registry, not in a guard.** The tool is only known once the SDK has read the message, so a guard would have to parse it too. A denied call is a failure of its tool, as any other.
- **`tools/list` shows every tool.** It asks the `IAuthorizer` nothing, and a model that calls a tool it may not run reads why.
- **The 401 of the endpoint is an `UnauthorizedException` of NestJS.** The application gets the right status also without `HttpErrorsModule`.

## Depends on / used by

- Uses: ddd-kit (`application`, `infrastructure`, `mcp`, `transport`), `@modelcontextprotocol/sdk`, the principal of [context](../context/README.md), the buses of [cqrs](../cqrs/README.md), the statuses of [http](../http/README.md) if it is imported, and the `LOGGER` token of [logging](../logging/README.md). It does not load pino.
- Used by: MCP clients.

## See also

[Flows](flows.md) · [Threat model](../../security/threat-model.md)
