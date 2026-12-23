# CQRS module

`/cqrs` provides the buses of ddd-kit by injection and registers their handlers. Issue #2, ADR-0002.
Checks: test-first with `pnpm vitest run src/cqrs`, then `pnpm check`.

## Specs

Quoted from issue #2 and the approved proposal:

- S1: "Decorators mark command, query and event handlers, and the module registers every provider that has one when the application starts"
- S2: "Two handlers for the same command or query stop the start with a clear error"
- S3: "The application passes its middlewares in an explicit order"
- S4: "The buses are injected with tokens, and no `@nestjs/cqrs` import exists"
- S5: "The subpath is exported and documented in the README"
- S6: "Observabilidad activada, con `observability: false` para quitarla"
- S7: Logger: "Usa el `ILogger` de `/logging`", and without it "Usa el `ConsoleLogger` de ddd-kit, sin instalar pino"
- S8: Metrics: "Usa el `IMetrics` de la aplicación", and without it "No registra métricas"
- S9: "Rechazar al arrancar los handlers con ámbito de petición", "con un error claro"

## Design

Decided by the parent; public names are fixed.

- Decorators `@CommandHandler(Type)`, `@QueryHandler(Type)` and `@EventHandler(Type, ...more)`. A class with one needs no `@Injectable()`. Each one accepts only a class that implements the matching handler interface for that message, checked by TypeScript.
- Tokens `COMMAND_BUS`, `QUERY_BUS`, `EVENT_BUS` (typed by the ports of ddd-kit, implemented by its in-memory buses) and `METRICS` (an `IMetrics`).
- `CqrsModule.forRoot(options?)`, global. Options: `observability` (default `true`), and `commandMiddlewares`, `queryMiddlewares`, `eventMiddlewares`: injection tokens of providers of the application, run in the order given. `eventMiddlewares` wrap a whole `publish` batch.
- Discovery with `DiscoveryModule` of `@nestjs/core` when the application starts, over the providers of every module. One instance is registered once, even if an alias (`useExisting`) exposes it too.
- `ObservabilityBusMiddleware` is the outermost middleware of the three buses, with the `SystemClock` of ddd-kit. `LOGGER` and `METRICS` are found wherever the application provides them, not only in a global module. Without metrics a no-op is used, never `InMemoryMetrics`, which grows without limit.
- `LOGGER` moves to `src/logging/logger.token.ts`, without pino, so `/cqrs` can import it; `/logging` still exports it, and `/cqrs` exports it too, for an application that brings its own `ILogger`. Importing `/cqrs` must work when pino is not installed.
- A handler that is request-scoped, directly or through a dependency, or transient, stops the start with an error that names the class and the reason. A duplicate uses `HandlerAlreadyRegisteredException` of ddd-kit.
- The README says from which life-cycle hook the handlers can be used, that observability writes one `info` entry per message (`error` for any failure) and never its content, and that handlers read the user and the correlation id from the execution context.

## Tasks

- [x] T1 (S1-S9) `/cqrs` with tests and docs. ADR-0008: observability is on by default, and handlers are singletons. Worker. Commit `feat(cqrs): ...`

Docs: README (usage section, status line), ROADMAP, ADR index.

## Log

- L1 (user, verbatim): "Que recomiendas con el punto 2? Yo dejaria la observavilidad por defecto no?"
- L2 (user, verbatim): "Adelante", to the proposal quoted in S6-S9.

- T1: RED `pnpm vitest run src/cqrs` before the implementation: the module spec did not load (no `./index.js`) and the pino import-graph test failed. GREEN and `pnpm check`: typecheck, lint, 58 tests, build. `/cqrs` without pino: import graph test over the sources, and an import of the packed tarball with pino not installed.
