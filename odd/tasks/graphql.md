# GraphQL module

`/graphql` connects the `graphql` subpath of ddd-kit to `@nestjs/graphql` on Apollo. Issue #7.
One pull request. Checks: test-first with `pnpm vitest run src/graphql`, then `pnpm check`.

## Specs

Quoted from issue #7 and the owner's answers:

- S1: "Connects the `graphql` subpath of ddd-kit to `@nestjs/graphql`: criteria and pagination inputs",
- S2: "the error format"
- S3: "and a complexity limit."
- S4: "To decide first: which GraphQL driver is supported." → "Apollo": "Express y Fastify, como el resto del kit. Apollo Server 5, que es lo que admite @nestjs/apollo 14"
- S5: "El kit envuelve GraphQLModule": "`GraphqlModule.forRoot({ maxComplexity, ... })` registra @nestjs/graphql con el driver, los errores y el límite ya puestos; acepta las demás opciones del driver"
- S6: "Es obligatorio indicarlo": "maxComplexity es obligatorio: cada aplicación elige su número, sin un valor por defecto arbitrario"

## Design

Module
- `GraphqlModule.forRoot(options: IGraphqlOptions)`. `IGraphqlOptions` is `{ maxComplexity: number }` plus `ApolloDriverConfig` without what the kit owns (`driver`, `formatError`, `autoTransformHttpErrors`) and without `subscriptions` and `installSubscriptionHandlers`.
- Subscriptions are left out because the WebSocket server of `@nestjs/apollo` runs queries and mutations too and skips Apollo plugins, so they would get around the limit. Nobody asked for them.
- It imports `GraphQLModule.forRootAsync({ driver: ApolloDriver, inject: [ModuleRef], useFactory })`. The options of the application are passed as they are, its `plugins` kept.
- `includeStacktraceInErrorResponses` is `false` unless the application sets it: Apollo sends the stack whenever `NODE_ENV` is not `production`.
- `maxComplexity` must be a finite number > 0, or `forRoot` throws `GraphqlModule: maxComplexity must be a finite number > 0`. `NaN`, from an environment variable that is not set, would let everything through.

Inputs (code-first)
- `CriteriaInput { filters: [FilterInput!], sorts: [SortInput!], pagination: PaginationInput }`, all nullable. `FilterInput { field: String!, operator: FilterOperator!, value: FilterValue }`, `SortInput { field: String!, direction: SortDirection! }`, `PaginationInput { page: Int, pageSize: Int }`. The classes are exported and implement the `IGraphQL*Input` interfaces of ddd-kit.
- `FilterOperator` and `SortDirection` are enums whose names are the values of `FILTER_OPERATOR` and `SORT_DIRECTION` (`eq`, `asc`).
- `FilterValue` is a scalar that lets everything through: `toCriteria` checks it. The default `parseLiteral` of graphql-js already reads lists and variables.
- `@CriteriaArg(options: IParseCriteriaOptions)` is the counterpart of `@QueryCriteria`: `Args('criteria', { type: () => CriteriaInput, nullable: true }, pipe)`. The pipe runs `toCriteria(input ?? {}, options)` and then `options.fields.assertAllowed(criteria)`, so the resolver gets a checked `Criteria` and nobody forgets the check.

Errors: the `formatError` of Apollo
- An exception of ddd-kit or of the application, or an unknown error: `toGraphQLError(error, registry)`, serialized. The registry is that of `ErrorStatuses` if `HttpErrorsModule` is there, as in `src/mcp/tool-server.ts`, else a new `ErrorStatusRegistry`.
- An `HttpException` of NestJS with a status of 400 to 599: `code` is the name of the status, `status` its number, and an array of messages goes to `errors`, below 500 only, as in `src/http/problem-details.filter.ts`. Share the trick of `HttpStatusError` and its own registry through `src/shared/` instead of copying it; `/http` must behave exactly as before.
- A `GraphQLError` that wraps nothing (syntax, validation, one thrown on purpose, the limit) goes out as Apollo formatted it, with its code.
- From 500 on, `GraphQL request failed` is logged at `error` through `LOGGER`, else `ConsoleLogger`, with `error` (the cause), `code`, `status`, `path` when there is one, and `correlationId` when there is a context.

Limit
- An Apollo plugin of the kit, in `didResolveOperation`, because only there are the variables known. `getComplexity` of `graphql-query-complexity` with the estimators, in order: fields whose name starts with `__` cost 0 (GraphiQL must load, and clients add `__typename`), `fieldExtensionsEstimator()` (the `complexity` option of `@Field` and `@Query`; a field costs at least 1, and through an interface the most that one of its objects declares), `simpleEstimator({ defaultComplexity: 1 })`.
- No resolved operation: do nothing, Apollo answers. Pass the name of the resolved operation, not that of the request, which can be an empty string.
- Above the limit: `GraphQLError` with `extensions: { code: 'QUERY_TOO_COMPLEX', status: 400, http: { status: 400 } }` and a message with the limit and the complexity. No resolver runs.
- If `getComplexity` throws a `GraphQLError`, the request fails too (never let it run uncounted): always with HTTP 400, and with the code `BAD_USER_INPUT` when it has none of its own and wraps no other error. An error that is not a `GraphQLError`, such as one of a `complexity` function, goes through as a 500.

Dependencies
- Optional peers that only `/graphql` loads: `@nestjs/graphql ^14.3.0`, `@nestjs/apollo ^14.3.0`, `@apollo/server ^5.5.5`, `graphql ^16.11.0` (what Apollo Server 5 takes; not 17), `graphql-query-complexity ^2.0.0`. The application also installs the Apollo integration of its adapter, `@as-integrations/express5` or `@as-integrations/fastify`: `@nestjs/apollo` loads it.
- The dev dependencies are installed already.

## Tasks

- [x] T1 (S1-S6) `src/graphql`, tests on Express and Fastify, `package.json` (export, peers, keyword), `ci.yml` lowest peers, isolation in `src/cqrs/imports.spec.ts`. Risk: item 3 (shares code of `/http`).
- [x] T2 (S1-S6) README, ADR-0015, `docs/features/graphql/README.md`, error catalog, threat model, C4 context, glossary, indexes, ROADMAP.

## Log

- L1 (user, verbatim): "Tenemos que hacer esta issue https://github.com/JSisques/nestjs-kit/issues/7"
- L2 (user): from one questionnaire, the answers quoted in S4 to S6.
- L3 (T1): Vitest loaded two copies of graphql 16, so `vitest.config.ts` has an alias. A variable that a scalar of the application rejects answered HTTP 500 with a 400 in the body: the limit now answers 400 for every `GraphQLError` that it finds.
- L4 (T1, T2): a worker wrote them; 561 tests passed. Its first run failed once in the lease test of `src/mikro-orm/outbox-inbox.spec.ts:284`, which this branch does not touch. It found that a negative cost, which a client can cause with its page size, paid for the rest of the query: a field now costs at least 1.
- L5 (verification of f62afbd): S1, S4, S6 and `/http` met. Four blockers, each with a test that failed before its fix in `graphql.guards.spec.ts`: a list of `__typename` was free, an interface hid the cost of its object, a value that graphql-js cannot serialize leaked and was not logged, and `forRoot` took the forbidden options from a variable. Also fixed: `includeStacktraceInErrorResponses: undefined`, and the class that the global pipes saw.
- L6: one slice above 400 lines on purpose: most of it is tests and docs of one module, as with `/mcp`.
- L7 (recheck of ba98027): blockers 1, 3 and 4 fixed. The interface still hid a cost that reads an argument only the object has: each object now gets its own arguments.
- L8: `main` moved: merged it, with ddd-kit 0.5, and the ADR of this module is the 0018. The native review of 69da299 timed out twice and the owner chose to open the pull request (#50) without it.
