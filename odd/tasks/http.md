# HTTP errors and validation module

`/http` answers every failed request with Problem Details, validates input and reads a `Criteria` from the query string. Issue #3.
Checks: test-first with `pnpm vitest run src/http`, then `pnpm check`.

## Specs

Quoted from issue #3 and the approved proposal:

- S1: "A global filter turns domain, application and transport exceptions into `application/problem+json`"
- S2: "NestJS's own `HttpException`s get the same format and keep their status"
- S3: "An unknown error answers 500 without exposing its message, and is logged"
- S4: "A pipe validates body, query and params with a Standard Schema and reports every invalid field"
- S5: "The subpath is exported and documented in the README"
- S6: "Funciona en Express y Fastify desde el principio."
- S7: "Cada módulo declara sus estados HTTP con `forFeature`, y la aplicación no arranca si dos se contradicen."
- S8: "Incluye un decorador para filtros y paginación con `parseCriteria`."
- S9: "El módulo se llama `HttpErrorsModule`"

## Design

Decided by the parent; public names are fixed.

- `HttpErrorsModule.forRoot(options?)`, global. Options: `statuses` (code to status) and `typeFor` (as in `toProblemDetails`). `HttpErrorsModule.forFeature(statuses)` in each feature module. Both feed one `ErrorStatusRegistry` of ddd-kit.
- The application may override a status that ddd-kit ships. Two declarations of the application (root or feature) that give one code different statuses stop the start with an error that names the code and both statuses. The same status twice is fine.
- The filter is registered by the module for the whole application and extends `BaseExceptionFilter` of NestJS, reusing what it can: `isHttpError`, headers already sent, and a response that is neither 4xx nor 5xx keep the behavior of NestJS. Outside HTTP (GraphQL, microservices) the filter returns nothing, which leaves the exception to the handler of that transport.
- The body comes from `toProblemDetails`, so title and hiding rules are written once, in ddd-kit. `instance` is the request path without the query string, which can hold private data. The content type is `application/problem+json`.
- `HttpException`: keeps its status; `code` is the name of the status in `HttpStatus` (`NOT_FOUND`); below 500 the message is the `detail`, and when its response has a list of messages, as the pipes of NestJS give, each one is an entry of `errors`. From 500 on, nothing of it is shown.
- Errors of the body parsers and of Fastify that NestJS recognizes with `isHttpError` keep their 4xx status in the same format (malformed JSON 400, body too large 413). Any other error with a `statusCode` is unknown: 500.
- Every answer from 500 on is logged once as `error`, with the error, `code`, `status`, `method` and path, through the `ILogger` under `LOGGER` wherever the application provides it, else the `ConsoleLogger` of ddd-kit. Answers below 500 are not logged. NestJS does not log the same error again.
- Validation: NestJS 12 already ships `StandardSchemaValidationPipe` and `@Body({ schema })`. `ProblemDetailsValidationPipe` extends it and only changes the failure: an `InvalidRequestException` of ddd-kit with every issue. In a body, `pointer` is a JSON Pointer, which starts at the property when the decorator names one (`@Body('address', { schema })`). In query and params, `parameter` is the name of the parameter. `HttpErrorsModule.forRoot` registers it for the whole application, and it is exported for one route.
- `@QueryCriteria(options)`: parameter decorator that gives the handler the `Criteria` of `parseCriteria`, read from the raw query string of the request.
- `/http` does not load pino. The lookup of `LOGGER` in any module already exists in `CqrsModule`: move it to `src/shared/` and use it in both.

## Tasks

- [x] T1 (S1-S9) `/http` with tests and docs. ADR-0009: Problem Details for every error, statuses declared per module, validation built on the pipe of NestJS. Worker. Commit `feat(http): ...`

Docs: README (usage section, status line), ROADMAP, ADR index.

## Log

- L1 (user, verbatim): "Adelante", to the proposal quoted in S6-S9.
- L2 (parent): NestJS 12 ships a Standard Schema pipe, so the kit extends it instead of writing its own.
- L3 (worker, T1): RED with a stub module, `pnpm vitest run src/http src/cqrs`: 50 failed, 25 passed. GREEN: `pnpm check` passes, 117 tests in 6 files, on Express and Fastify.
- L4 (worker): the exported pipe needs `forRoot` (or a filter of the application) to answer 400; its test checks the exception it throws. `/http` also exports `LOGGER`, as `/cqrs` does. The `/http` import check extends `src/cqrs/imports.spec.ts`.
- L5 (worker): known limits. `toProblemDetails` of ddd-kit 0.3.0 has no title for 413 (`HTTP 413`). The `detail` of a route not found is the message of NestJS, which repeats the query string to the client; `instance` and the log do not.
- L6: the review found that the filter passed non-HTTP exceptions to `BaseExceptionFilter`, which writes an HTTP response. Reproduced through `ExternalContextCreator`, as GraphQL runs its resolvers, and fixed.
