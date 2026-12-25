---
title: MCP flows
owner: JSisques
sources:
  - src/mcp/mcp-endpoint.ts
  - src/mcp/tool-server.ts
  - src/shared/authenticate.ts
  - src/shared/bearer-token.ts
  - src/shared/permissions.ts
verified: c285564
status: current
---

# Flows

## Tool call

```mermaid
sequenceDiagram
    autonumber
    actor C as MCP client
    participant E as McpEndpoint
    participant A as IAuthenticator
    participant T as ToolServer
    participant Z as IAuthorizer
    participant B as Bus
    participant L as Logger
    C->>E: POST /mcp with a bearer token
    alt the origin is not allowed
        E-->>C: 403
    else no token, and anonymous access is off
        E-->>C: 401
    else
        E->>A: authenticate(token)
        alt rejected
            A-->>E: UnauthenticatedException
            E-->>C: 401
        else accepted
            A-->>E: userId and tenantId
            alt the body is a batch
                E-->>C: 400
            else a single message
                E->>T: Handle, in the context of the user
                opt the tool asks for permissions
                    T->>Z: can(userId, tenantId, permission), for each one
                    Z-->>T: Granted or denied
                end
                alt one is denied
                    T-->>C: 200 with isError, FORBIDDEN and 403
                else it succeeds
                    T->>B: The command or query of the tool
                    B-->>T: Result
                    T-->>C: 200 with the result
                else it fails
                    T->>B: The command or query of the tool
                    B-->>T: Exception
                    T->>L: One error entry, from status 500 on
                    T-->>C: 200 with isError
                end
            end
        end
    end
```

- A tool that fails answers HTTP 200: in MCP the failure is part of the result, so that the model can read it.
- An anonymous call to a tool that asks for permissions fails with `UNAUTHENTICATED` and 401, without asking the `IAuthorizer`.
- Global guards of the application run before all of this.
- When the client disconnects, the command keeps running.
