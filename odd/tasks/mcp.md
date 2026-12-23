# MCP module

`/mcp` serves the tools of the `McpToolRegistry` of ddd-kit over Streamable HTTP. Issue #10.
One pull request. Checks: test-first with `pnpm vitest run src/mcp`, then `pnpm check`.

## Specs

Quoted from issue #10 and the owner's answers:

- S1: "Serves the tools of the `McpToolRegistry` of ddd-kit from a NestJS controller, with a decorator that registers a tool."
- S2: "To decide first: the transport" → "Sin sesiones": each `POST` is independent and works with several instances.
- S3: "and how each session is authenticated" → "IAuthenticator de ddd-kit": "el módulo lee el Bearer, responde 401 si falta o no es válido y rellena el contexto", so "los handlers reciben userId y tenantId en el contexto de ejecución".
- S4: "No arranca, salvo allowAnonymous": without an `IAuthenticator`, "El olvido da un error al iniciar; un MCP público se declara de forma expresa."

## Design

- `McpModule.forRoot({ server: { name, version }, path?, allowAnonymous?, allowedOrigins? })`. Path `/mcp` by default. It is a controller, so the global prefix, versioning and guards of the application apply.
- `@McpTool()` marks a provider that implements `IMcpTool`, as `@HealthIndicator()` does. Tools are singletons; a repeated name stops the start.
- The application provides its `IAuthenticator` under `AUTHENTICATOR`. With `allowAnonymous`, a request without `Authorization` runs as anonymous, and one that has it is still authenticated if there is an authenticator.
- 401 carries `WWW-Authenticate`. Any other failure of the authenticator goes to the exception filter of the application.
- The principal fills the execution context around the whole call, tool included. The correlation id is that of the request.
- `GET` and `DELETE` answer 405, as the MCP specification asks of a server without streams or sessions.
- The MCP specification requires the server to check `Origin`: a request that has one is rejected with 403 unless `allowedOrigins` lists it.
- The statuses of `HttpErrorsModule` decide what a failed tool shows. A failure of 500 or more is logged, because the client only gets a generic message.
- `@modelcontextprotocol/sdk` is an optional peer that only `/mcp` loads.

## Tasks

- [x] T1 (S1-S4) Module, tests, README, ADR-0013, architecture docs. Inline. Branch `feat/mcp`. Risk: item 2 (authentication).

## Log

- L1 (user, verbatim): "Tenemos que hacer esta issue https://github.com/JSisques/nestjs-kit/issues/10"
- L2 (user): from two questionnaires, the answers quoted in S2 to S4.
- L3 (T1 evidence): `pnpm check` passes; S1 to S4 are proved by `src/mcp/mcp.module.spec.ts`, on Express and Fastify, and the isolation of the SDK by `src/cqrs/imports.spec.ts`. Code in f401adb, corrections of L4 in the next commit.
- L4 (review and verification): the native review approved f401adb and asked for two tests, now added: identity headers of an anonymous request, and the console logger. The independent verifier found that a batch that cancels its own request hung forever, fixed by ignoring cancellations, and that an authenticator that resolves to nothing let the request in as anonymous, now a 401. Both have tests that failed before. Two calls with one id in a batch both run and give one answer: invalid JSON-RPC, left to the SDK.
