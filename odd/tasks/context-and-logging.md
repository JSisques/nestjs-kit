# Context and logging modules

First modules of release 0.1.0: `/context` opens the execution context of each request, and `/logging` binds `ILogger` to pino. Issue #1.
Checks: test-first with `pnpm vitest run <spec>`, then `pnpm check`.

## Specs

Quoted from issue #1 and the approved proposal:

- S1: "A module with `forRoot` and `forRootAsync` provides `ILogger` under an injection token"
- S2: "A request opens an execution context from its headers, and the entries logged while it runs carry its correlation id"
- S3: "Two requests at the same time never share a correlation id"
- S4: "NestJS's own logs can go through the same `ILogger`"
- S5: "The subpath is exported and documented in the README"
- S6: "`pino` directly, as an optional peer. Not `nestjs-pino`"
- S7: "Contexto de ejecución: en su propio subpath, `/context`, porque CQRS y HTTP también lo necesitan. Así no tendrían que depender de logging."
- S8: "Datos ocultos por defecto en los logs: las cabeceras `authorization`, `cookie` y `set-cookie`. Cada aplicación podría ampliar la lista."

## Design

Decided by the parent; public names are fixed.

- `src/context/`: `ContextModule`, imported once by the root module. It adds a middleware to the HTTP adapter, before the body parser, which calls `executionContextFromHeaders(req.headers)`, sets the `x-correlation-id` response header from `responseCorrelationId`, and runs the rest of the request inside `runWithMessage({ context, messageId: null }, next)`. The context passed on has only the `IExecutionContext` fields. Works on Express and Fastify, also with a global prefix and on a 404.
- `src/logging/`: `LoggingModule.forRoot(options?)` and `forRootAsync(options)`, global. Providers exported: `LOGGER` (token, an `ILogger`) and `NestPinoLogger` (a NestJS `LoggerService`, used as `app.useLogger(app.get(NestPinoLogger))`). Both write to one pino instance.
- Options `ILoggingOptions`: `level` (default `info`), `redact` (paths added to the defaults, never replacing them), `destination` (a pino destination stream).
- `PinoLogger` implements `ILogger`: levels map by name. It keeps the contract of the port: a log call never throws, whatever the fields hold. An `Error` in a top-level field is written with its name or type, message and stack.
- `NestPinoLogger` maps log to info, error, warn, debug, verbose to trace, fatal. The last string argument that NestJS passes as context goes in the `context` field, and the stack of an error in `stack`.
- `correlationId` comes from `currentExecutionContext()` of ddd-kit in every entry of that pino instance, and wins over a field of the same name. Outside a request the field is absent. `/logging` does not import `/context`.
- Redaction covers each default header at the top level, in `headers`, and in `<any field>.headers`, for example `req.headers`. Names are matched in lower case, as Node delivers them; document that limit.
- `pino` is an optional peer (`peerDependenciesMeta`) and a dev dependency. The root entry point does not re-export the modules (ADR-0003).

## Tasks

- [x] T1 (S2, S3, S5, S7) `/context` with tests and docs, ADR-0006 (the context has its own subpath). Worker. Commit `feat(context): ...`
- [x] T2 (S1, S2, S4, S5, S6, S8) `/logging` with tests and docs, ADR-0007 (pino without nestjs-pino). Worker. Commit `feat(logging): ...`

Docs in both: README (module table, short usage section, status line), ROADMAP order and table, ADR-0005 (five subpaths), the ADR index, and the `feature_request.yml` module list.

## Log

- L1 (user, verbatim): "Si, me encaja pino."
- L2 (user, verbatim): "Si", to the proposal quoted in S7 and S8, which said it adds a fifth subpath to 0.1.0.
- L3 (T1): RED, `pnpm vitest run src/context` without the module (suite failed to import), then 2 of 12 failing until the module was made `@Global()` so it runs before the middleware of the root module. GREEN, 14 of 14 on Express and Fastify.
- L4 (T1): with a global prefix, Nest mounts module middleware under the prefix only, so a path outside it that matches no route gets no context. Routes excluded from the prefix do. Documented in the README.
- L5 (T2): RED, `pnpm vitest run src/logging` without the module (suite failed to import), then 1 of 15 failing (a stack without a context was read as the context). GREEN, 15 of 15.
- L6 (T2): pino throws on a getter that throws, so the entry is then written with `fields: "[unserializable fields]"`, as the console logger of ddd-kit does.
- L7: the review approved the two commits, with advisories. Reproduced and fixed, RED first: a body that Express cannot parse had no context, `rawHeaders` was written in clear, `Date` and `URL` fields lost their value, and NestJS errors lost their cause. The middleware moved from the module to `HttpAdapterHost.init$`, which also ends the limit of L4 and the need for `@Global()` of L3.
- L8 (user, verbatim): "Si", to adding `debug` to `ILogger` in ddd-kit (JSisques/ddd-kit#443). It is on npm in `0.3.0`, and the peer is now `^0.3.0`.
