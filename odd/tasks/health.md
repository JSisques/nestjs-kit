# Health module

`/health` serves liveness and readiness from the health indicators of the application. Issue #4, the last module of 0.1.0.
Checks: test-first with `pnpm vitest run src/health`, then `pnpm check`.

## Specs

Quoted from issue #4 and the approved proposal:

- S1: "Liveness answers without running any indicator"
- S2: "Readiness runs every registered indicator, and fails when one is unhealthy"
- S3: "The application registers its indicators as providers"
- S4: "`/health/live` y `/health/ready`, configurables y fuera del prefijo global."
- S5: "`ready` falla en cuanto empieza el cierre, y `live` sigue respondiendo."
- S6: "la respuesta dice qué dependencia falla; el detalle va solo al log."
- S7: "The subpath is exported and documented in the README"

## Design

Decided by the parent; public names are fixed.

- `HealthModule.forRoot(options?)`. Options: `livePath` (default `/health/live`), `readyPath` (default `/health/ready`) and `timeoutMs` (of `HealthAggregator`).
- `@HealthIndicator()` marks a provider class; TypeScript accepts only one that implements `IHealthIndicator`. The module finds them in every module when the application starts, once per instance, and builds one `HealthAggregator` of ddd-kit, which rejects a repeated name and so stops the start. A request-scoped or transient indicator stops the start too: `assertSingleton` of `/cqrs` moves to `src/shared/` and serves both, each with its own wording.
- The two routes are registered directly on the HTTP adapter, not with a controller. A probe has no credentials and no version: it must not meet the global prefix, the versioning, or the global guards, interceptors and pipes of the application. Express and Fastify.
- Liveness: `toLivenessResponse` of a healthy report without indicators, always 200. Readiness: `toReadinessResponse`, 200 or 503, after removing the `details` of each indicator, which can hold hosts.
- Each indicator that is unhealthy writes one `warn` entry per readiness check, with `indicator`, `details` and `error` as top-level fields, through the `ILogger` under `LOGGER` or else the `ConsoleLogger` of ddd-kit, as `/http` does. A healthy check writes nothing.
- When the shutdown starts, readiness answers 503 with `status` `unhealthy` and no indicators, without running or logging them, because the dependencies are closing. It must happen before other modules finish their `onModuleDestroy`; check the order NestJS really uses.
- The README says: it needs `app.enableShutdownHooks()`; the server stops accepting connections when the shutdown hooks end, so with a fast shutdown a probe may never see the 503; and liveness ignores the dependencies on purpose, because an orchestrator restarts what fails it.
- `/health` does not load pino.

## Tasks

- [x] T1 (S1-S7) `/health` with tests and docs. ADR-0010: probes are routes of the adapter, and details stay in the log. Worker. Commit `feat(health): ...`

Docs: README (usage section, status line), ROADMAP, ADR index.

## Log

- L1 (user, verbatim): "adelante", to the proposal quoted in S4-S6.

- 2026-12-23 T1 done. RED: `pnpm vitest run src/health src/cqrs/imports.spec.ts` failed because `/health` did not exist. GREEN: `pnpm vitest run src/health src/cqrs` 51 passed. `pnpm check`: 7 files, 153 tests, typecheck, lint and build pass.
- Shutdown order of NestJS 12 (`nest-application-context.js`): `beforeClose` of the adapter, `onModuleDestroy` module by module (the root first), `beforeApplicationShutdown`, server close, `onApplicationShutdown`. So `/health` hooks `beforeClose`; with `onModuleDestroy` instead, the shutdown test answered 200 on Express and Fastify.
- L4 (parent): the kit failed on NestJS 12.0.0, which its peer range allowed. Measured version by version: 12.7.0 is the lowest that passes every test, and pino works from 10.0.0. The range is now `^12.7.0`, and CI checks the lowest versions. The packed kit was installed with npm in a new application that used the five modules together.
- L5: the review found that a path without a leading slash never matched on Express. Reproduced and fixed: the slash is optional, as in a controller.
