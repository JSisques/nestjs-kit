---
title: Error catalog
owner: JSisques
sources:
  - src/context/**
  - src/cqrs/**
  - src/http/**
  - src/health/**
  - src/logging/write.ts
  - src/mikro-orm/**
  - src/typeorm/**
  - src/mcp/**
  - src/graphql/**
  - src/trpc/**
  - src/grpc/**
  - src/metrics/**
  - src/messaging/**
  - src/jobs/**
  - src/auth/**
  - src/rate-limit/**
  - src/shared/assert-singleton.ts
  - src/shared/authenticate.ts
  - src/shared/bearer-token.ts
  - src/shared/describe-http-error.ts
  - src/shared/public.decorator.ts
  - src/shared/scoped-unit-of-work.ts
  - src/shared/sql-*.ts
  - src/shared/write-aggregate.ts
verified: c55a88c
status: current
---

# Error catalog

The errors that the kit raises or answers. The codes that an application declares are its own.

## The application does not start

All of these are wiring mistakes: fix the code and start again.

| Message | Cause | Raised in |
|---|---|---|
| `<class> cannot be a handler: it is request-scoped, directly or through a dependency. Handlers must be singletons.` | A handler, or something it injects, is request-scoped. Read the user and the correlation id from `currentExecutionContext()` instead | `src/shared/assert-singleton.ts` |
| `<class> cannot be a handler: it is transient. Handlers must be singletons.` | A transient handler | `src/shared/assert-singleton.ts` |
| `<class> cannot be a health indicator: …` | The same two causes, in an indicator | `src/shared/assert-singleton.ts` |
| `A handler is already registered for <message>` | Two handlers for one command or query | ddd-kit, `HandlerAlreadyRegisteredException` |
| `<class> cannot be an MCP tool: …` | The same two causes, in a tool | `src/shared/assert-singleton.ts` |
| `McpToolRegistry: a tool named "<name>" is already registered` | Two tools share a `name` | ddd-kit, `McpToolRegistry` |
| `McpModule: provide an IAuthenticator under AUTHENTICATOR, or set allowAnonymous to serve the tools to anyone.` | No module provides `AUTHENTICATOR` | `src/mcp/mcp-endpoint.ts` |
| `McpModule: <class> has @RequirePermissions. Provide an IAuthorizer under AUTHORIZER.` | A tool asks for permissions, and no module provides `AUTHORIZER` | `src/mcp/tool-server.ts` |
| `AuthModule: set at least one credential.` | `credentials` is empty, so nobody could sign in | `src/auth/auth.module.ts` |
| `AuthModule: no module provides the authenticator of "<credential>".` | No module provides the token in `authenticator` | `src/auth/auth.guard.ts` |
| `AuthModule: import ContextModule in the root module.` | The guard has no request to fill | `src/auth/auth.guard.ts` |
| `AuthModule: "<a>" and "<b>" read the same place of the request.` | Two credentials use the same cookie, or two have no `cookie` | `src/auth/auth.module.ts` |
| `GraphqlModule: maxComplexity must be a finite number > 0` | `maxComplexity` is missing or not positive, often an environment variable that is not set | `src/graphql/graphql.module.ts` |
| `GraphqlModule: <option> is not accepted` | An option that the kit owns, or subscriptions, which would skip the limit | `src/graphql/graphql.module.ts` |
| `GraphqlModule: <class>.<method> is a field with @RequirePermissions, which NestJS ignores. Set fieldResolverEnhancers: ['guards'].` | A `@ResolveField`, or its class, declares permissions that nobody would check | `src/graphql/assert-permissions-run.ts` |
| `MetricsModule: set a token or readers, or set allowAnonymous to serve the metrics to anyone.` | `token` is missing or empty, often because its environment variable is not set, and there are no `readers` | `src/metrics/metrics.module.ts` |
| `MetricsModule: the token cannot contain whitespace.` | Often the final line break of a secret file | `src/metrics/metrics.module.ts` |
| `RateLimitModule: limit must be an integer > 0`, or `windowMs` | A value that is missing or not a positive integer, often an environment variable that is not set | `src/rate-limit/options.ts` |
| `@RateLimit: limit must be an integer > 0`, or `windowMs` | The same, in a decorator | `src/rate-limit/options.ts` |
| `RateLimitModule: redis must be the options of a Redis connection, not a client` | A client instance in `redis` | `src/rate-limit/rate-limit.module.ts` |
| `TrpcModule: maxBatchSize must be an integer > 0`, or `maxSubscriptions` | A value that is missing or not a positive integer, often an environment variable that is not set | `src/trpc/trpc.module.ts` |
| `TrpcModule: maxSubscriptionMs must be an integer from 1 to 2147483647` | The same, or a time that `setTimeout` does not take | `src/trpc/trpc.module.ts` |
| `TrpcModule: import ContextModule in the root module.` | The procedures would have no execution context | `src/trpc/trpc-endpoint.ts` |
| `TrpcModule: import AuthModule, or set allowAnonymous to serve the procedures to anyone.` | Nothing authenticates the procedures | `src/trpc/trpc-endpoint.ts` |
| `TrpcModule: no module provides <class>.` | A router of `routers` is in the `providers` of no module | `src/trpc/trpc-endpoint.ts` |
| `TrpcModule: <class> has a lazy router, whose procedures cannot be checked at startup.` | `lazy()` of tRPC in a router | `src/trpc/trpc-endpoint.ts` |
| `TrpcModule: build the procedure "<path>" with trpc of @jsisques/nestjs-kit/trpc: any other one runs without authentication.` | A procedure of another `initTRPC` | `src/trpc/trpc-endpoint.ts` |
| `TrpcModule: remove errors() from the procedure "<path>": it replaces the errors of the kit, which hide the internals.` | A procedure with `.errors()` | `src/trpc/trpc-endpoint.ts` |
| `connectGrpc: maxStreams must be an integer > 0` | A value that is not a positive integer, often an environment variable that is not set | `src/grpc/open-streams.interceptor.ts` |
| `The invalid .proto definition (file at "<path>" not found)` | `connectGrpc` got a `.proto` file that is missing, often not copied by the build, or that does not load | NestJS, from `startAllMicroservices()` |
| `The invalid gRPC package (package "<name>" not found)` | No `.proto` file has that `package` | NestJS, from `startAllMicroservices()` |
| `Cannot find package 'grpc-health-check'`, or `'@grpc/reflection'` | `HealthModule` or `reflection` is used with `connectGrpc` and the library is not installed | Node.js, from `startAllMicroservices()` |
| `HttpErrorsModule: two statuses are declared for <code>: <a> and <b>.` | Two modules disagree on the status of a code | `src/http/error-statuses.ts` |
| `Status for <code> must be an integer between 400 and 599, got <status>` | An invalid status in `forRoot` or `forFeature` | ddd-kit, `ErrorStatusRegistry` |
| `HealthAggregator: more than one indicator is named "<name>"` | Two indicators share a `name` | ddd-kit, `HealthAggregator` |
| `HealthAggregator requires timeoutMs to be a number > 0` | An invalid `timeoutMs` | ddd-kit, `HealthAggregator` |
| `MikroOrmPersistenceModule: inboxLeaseMs must be a finite number > 0` | An invalid `inboxLeaseMs` | `src/mikro-orm/mikro-orm.module.ts` |
| `TypeOrmPersistenceModule: inboxLeaseMs must be a finite number > 0` | An invalid `inboxLeaseMs` | `src/typeorm/typeorm.module.ts` |
| `MessagingModule: backend.type must be "redis"` | Another type, or none, as with the old `connection` | `src/messaging/options.ts` |
| `MessagingModule: backend must have the options of a Redis connection, not a client` | A client instance in `backend` | `src/messaging/options.ts` |
| `MessagingModule: relay.queues must name at least one queue` | An empty list | `src/messaging/messaging.module.ts` |
| `MessagingModule: relay.intervalMs must be a finite number > 0` | An invalid `intervalMs` | `src/messaging/messaging.module.ts` |
| `JobsModule: backend must have the options of a Redis connection, not a client` | A client instance in `backend` | `src/jobs/options.ts` |
| `JobsModule: backend.url must be a redis:// or rediss:// URL` | Another text in `backend.url`, which the message does not show | `src/jobs/options.ts` |
| `JobsModule: backend.keyPrefix does not work with BullMQ, use prefix` | A `keyPrefix` | `src/jobs/options.ts` |
| `JobsModule: backend must have the options of a PostgreSQL connection, not a pool or a client` | A pool or a client in `backend` | `src/jobs/options.ts` |
| `JobsModule: backend.url must be a postgres:// or postgresql:// URL` | Another text in `backend.url`, which the message does not show | `src/jobs/options.ts` |
| `JobsModule: backend.url must not have "options"` | An `options` parameter in the URL, which would replace the schema of the connection | `src/jobs/options.ts` |
| `JobsModule: with postgres, prefix must be a name of a schema: …` | A `prefix` with other characters, such as `-`, or longer than 63 | `src/jobs/options.ts` |
| `JobsModule: backend.type must be "redis" or "postgres", or backend an IJobsBackend` | Another `type`, or an object without the methods of `IJobsBackend` | `src/jobs/options.ts` |
| `JobsModule: prefix must not be empty` | An empty `prefix` | `src/jobs/options.ts` |
| `JobsModule: retry.attempts must be an integer > 0`, `shutdownTimeoutMs must be a finite number >= 0` | An invalid option | `src/jobs/options.ts` |
| `Two jobs for the queue "<queue>"` | Two handlers of one queue | `src/jobs/job-runner.ts` |
| `<class> cannot be a job handler: …` | A request-scoped or transient handler | `src/shared/assert-singleton.ts` |
| `<class>: a job with maxSilenceMs cannot come from useFactory` | The health indicator is created before that handler, so it would not watch it. List the class in `providers` | `src/jobs/job-runner.ts` |
| `<class>: the name of a queue must not be empty nor have ":"` | An invalid `queue` | `src/jobs/job-runner.ts` |
| `<class>: concurrency must be an integer > 0`, `maxSilenceMs must be a finite number > 0` | An invalid option | `src/jobs/job-runner.ts` |
| `<class>: the pattern or the time zone of its schedule is not valid` | An invalid `pattern` or `tz` | `src/jobs/bullmq-workers.ts` |
| `<class>: <reason>` | The backend of the application cannot run that job | `assertJob` of that backend |
| `RateLimitModule: import forRoot once, in the root module.` | Two modules import it, and each would count every request | `src/rate-limit/rate-limit.module.ts` |
| `RetryPolicy requires …` | An invalid `consumer.retry` | ddd-kit, `RetryPolicy` |
| `<class> cannot be an integration event handler: …` | A request-scoped or transient handler | `src/shared/assert-singleton.ts` |
| `InMemoryMessageConsumer: a handler is already registered for event name "<name>"` | Two integration event handlers of one name | ddd-kit, `InMemoryMessageConsumer` |
| `Nest can't resolve dependencies of … MESSAGE_CONSUMER` | No global module provides `OUTBOX`, `INBOX` or `DEAD_LETTER_QUEUE` | NestJS |
| `Queue name cannot contain :` | A name in `relay.queues` or `consumer.queue` with a colon | BullMQ |
| `UnknownElementException` of NestJS | A token in `commandMiddlewares`, `queryMiddlewares` or `eventMiddlewares` that no module provides | `src/cqrs/cqrs.module.ts:CqrsModule.get` |

## A request fails

With `HttpErrorsModule.forRoot`, the client gets Problem Details. "Retryable" means that the same request can succeed later.

| Code | HTTP | Cause | What the client sees | Retryable |
|---|---|---|---|---|
| `INVALID_REQUEST` | 400 | The schema or `@QueryCriteria` rejected the input | Every issue in `errors` | No |
| Code of an exception of ddd-kit or of the application | As declared; ddd-kit ships defaults for its own | A rule of the domain or the application failed | Its message below 500, generic from 500 on | Depends on the code |
| The same, with no declared status | 500 | Neither `forRoot` nor `forFeature` declares its status | Generic detail, with the code | No |
| `JOB_NOT_PUBLISHED` | 503 | The backend is down, did not answer in 2 seconds or, in PostgreSQL, has no migrations in the schema of the prefix; the cause is in the log (`src/jobs/job-publisher.ts`) | Generic detail | Yes, with the same id: the job may have arrived |
| `HANDLER_NOT_FOUND` | 500 | A command or query without a handler | Generic detail | No |
| Name of the status, such as `NOT_FOUND` or `PAYLOAD_TOO_LARGE` | That of the exception | An `HttpException`, an unknown route or the body parser | Its message below 500, generic from 500 on | Depends on the status |
| `INTERNAL_ERROR` | 500 | Anything else | `An unexpected error occurred.` | Unknown |

To find the cause of a 500, take `x-correlation-id` from the response, which `ContextModule` adds, and search the log for the entry `Request failed` with that `correlationId`.

`setPrincipal: call it in a request that ContextModule opened, outside the handlers of commands, queries and events.` is an `INTERNAL_ERROR`: import `ContextModule`, and call `setPrincipal` in a guard or a middleware (`src/context/request-message.ts`).

With `AuthModule`, also without `HttpErrorsModule`:

| Answer | Cause | What to do |
|---|---|---|
| 401 | No credential, or its authenticator rejected it. `WWW-Authenticate` comes only if one of the credentials is a token | Sign in again, or mark the route `@Public()` |
| 403 | The user lacks a permission of the route or its controller | Grant it |
| 500, `AuthModule: provide an IAuthorizer under AUTHORIZER to use @RequirePermissions.` | No module provides `AUTHORIZER` | Provide it |
| `AuthModule: only HTTP routes and GraphQL resolvers can be authenticated. Of a microservice, only the methods of connectGrpc.` | The global guard ran for something else, such as a message of a WebSocket gateway | Mark it `@Public()` and authenticate it in the application |

With `RateLimitModule`, also without `HttpErrorsModule`:

| Answer | Cause | What to do |
|---|---|---|
| 429 `Too many requests` with `Retry-After` | The client is over the limit, or its address sent too many invalid credentials; nothing ran | Retry after the seconds of `Retry-After`. If the limit is too low, raise it |

## Persistence fails

These come from `/mikro-orm` and `/typeorm`. A request that lets one through answers as the table above says.

| Error | HTTP | Cause | What to do |
|---|---|---|---|
| `VersionConflictException`, code `VERSION_CONFLICT` | 409 | `save` or `delete` of an aggregate that someone else changed, or a new one whose id is stored; or an `append` to a stream that is at another version | Load it again and retry, or give up |
| `UnitOfWorkNotActiveException`, code `UNIT_OF_WORK_NOT_ACTIVE` | 500 | `outbox.append` or `afterCommit` outside a `run`, `manager`, a repository, the outbox, the inbox, the dead letter queue or `read` and `readAll` of the event store of `/typeorm` in code that outlived its run, or a nested run that ends after the outer work settled | Call it inside a command or `run`, and await nested runs |
| `A nested run of this unit of work is still running: await it before starting another one` | 500 | Two nested runs of one unit at the same time. Inside an `em.transactional`, also two parallel `save`, `delete` or `append` | Await the first before the second |
| `current transaction is aborted, commands ignored until end of transaction block` | 500 | A statement of the command failed and the handler caught its error | Let the error out, or put that statement in a nested `run` |
| `Unknown field in a Criteria: <field>` | 500 | A filter or sort of `/typeorm` names something that the entity does not have | Map in the `FilterFieldRegistry` only properties of the entity |
| `<child> <id> belongs to another aggregate` | 500 | `save` of `/typeorm` got a new child whose id is already stored | Use ids that are unique among all aggregates. To move a child, save first the aggregate that loses it |
| `<child> <id> is repeated in its aggregate` | 500 | The model of `/typeorm` has two children with one id | Give each its own id |
| `<entity>.<relation> is not in the relations of its repository` | 500 | The model of `/typeorm` has children that the repository does not load | Name the relation in `relations`, or leave it out of the model |
| `A repository needs an entity with a single primary key` | 500 | A repository over an entity with a composite primary key, on first use | Give the entity a single primary key |
| `Event <name> is not in the events of MikroOrmPersistenceModule`, or `TypeOrmPersistenceModule` | 500 | The event store got an event that the application does not declare | Declare it in `events` of `forRoot`, also when it is no longer recorded |
| `Stored event <name> at position <n> cannot be built` | 500 | The application no longer declares the event, or its function in `events` threw: see the `cause` | Declare it, or make its function accept what is stored |
| `<class> declares no static EVENT_NAME` | 500 | The event store got an event without its stable name | Declare it in the class |
| `relation "outbox_messages" does not exist`, or `inbox_messages`, or `stored_events`, or `dead_letter_messages` | 500 | Its migration did not run. The application starts and fails on first use | Create the migration and run it |
| `Metadata for entity <entity> not found` of MikroORM, or `No metadata for "<entity>" was found.` of TypeORM | 500 | The entity is missing from `entities`. The application starts and fails on first use | Add the entity, and create its migration |
| `Event aggregateVersion in stream <stream> must be <n>, got <m>` | 500 | The version of an appended event does not follow `expectedVersion` | Number the events of the stream one by one |
| `Several after-commit actions failed`, an `AggregateError` | 500 | More than one `afterCommit` action or publication of events failed. The data is already committed | Read its `errors`. Do not repeat the command without checking what was stored |

## A replay fails

`deliver` of `MESSAGE_CONSUMER` rejects with `MessagingModule: no handler takes the event "<name>"` in an application without a handler for that event (`src/messaging/integration-event-consumer.ts`). Replay it in the application that has the handler. The dead letter is still in the queue.

## An MCP request fails

These come from `/mcp`, with or without `HttpErrorsModule`.

| Answer | Cause | What to do |
|---|---|---|
| 401 with `WWW-Authenticate: Bearer` | No token | Give the client a token |
| 401 with `error="invalid_token"` | The authenticator rejected the token, or the header is not a bearer token | Get a new token |
| 403 `Origin not allowed` | A web page calls from an origin that is not in `allowedOrigins` | Add the origin, if you trust it |
| 400 | Malformed JSON or message, or an unsupported `MCP-Protocol-Version` | Fix the client |
| 400 `JSON-RPC batches are not supported: send one message per request` | The body is an array, even with one message | Send each message in its own request |
| 406 | `Accept` does not list both `application/json` and `text/event-stream` | Send both |
| 415 | The body is not `application/json` | Send JSON |
| 405 | `GET`, `DELETE`, `PUT` or `PATCH`: only `POST` is supported | None: clients handle it |
| 200 with a JSON-RPC `error` | An unknown tool or method | Fix the client |
| 200 with `isError`, `FORBIDDEN` and 403 | The `IAuthorizer` denied a permission of the tool | Grant it to the user, if they should have it |
| 200 with `isError`, `UNAUTHENTICATED` and 401 | An anonymous call to a tool that asks for permissions | Give the client a token |
| 200 with `isError` | The tool failed; its `code` and `status` are those of the exception | From 500 on, search the log for `MCP tool failed` |

## A GraphQL request fails

These come from `/graphql`, with or without `HttpErrorsModule`. Each error has its `code` in `extensions`, and those of the kit their `status`.

| Answer | Cause | What to do |
|---|---|---|
| 400 `QUERY_TOO_COMPLEX` | The operation costs more than `maxComplexity`; no resolver runs | Ask for less, or raise the limit |
| 400 `BAD_USER_INPUT` | Wrong variables, or a query with too many nodes to count | Fix the client |
| 400 `GRAPHQL_PARSE_FAILED` or `GRAPHQL_VALIDATION_FAILED` | The query is not valid for the schema | Fix the client |
| 400 `INVALID_REQUEST` | A scalar of the application rejected a value | Fix the client |
| 200 with `INVALID_REQUEST` | `@CriteriaArg` rejected a value, the page, or a field or operator outside the `FilterFieldRegistry`; every issue in `errors`, with its own `code` | Fix the client |
| 200 with `UNAUTHORIZED` or `FORBIDDEN` | The guard of `/auth` rejected that field, which did not run. The mutations after it did not either, if its type does not accept `null` | Sign in again or grant the permission |
| 200 with the code of an exception, or the name of a status | A resolver or a guard failed | Below 500 the message says why; from 500 on, search the log for `GraphQL request failed` |

## A tRPC call fails

These come from `/trpc`, with or without `HttpErrorsModule`. The error of a call has its `code` and `status` in `data.problem`, and what is refused before tRPC reads the request, such as the 429 of `/rate-limit`, is answered as in any route. Those of a subscription come as an event of a 200.

| `status` and `code` | Cause | What to do |
|---|---|---|
| 400 `BAD_REQUEST`, `Batch call exceeds maximum size` | More calls than `maxBatchSize`; none runs | Set `maxItems` in the link of the client |
| 400 `INVALID_REQUEST` | The schema rejected the input; every issue in `errors` | Fix the client |
| 401 `UNAUTHORIZED` | No valid credential; the procedure did not run | Sign in again, or use `trpc.publicProcedure` |
| 403 `FORBIDDEN` | The user lacks a permission | Grant it |
| 404 `NOT_FOUND`, `No procedure found on path …` | The client and the server do not have the same routers | Deploy both, or fix the path |
| 405 `METHOD_NOT_SUPPORTED` | A mutation with `GET`, or a query with `POST` | Use the client of tRPC |
| 415, sometimes as Problem Details | A body that is not JSON | Send JSON; upload files to a REST route |
| 429, `Too many subscriptions` | The client has `maxSubscriptions` open in this instance. One whose client vanished counts until `maxSubscriptionMs` | None if a place is free soon: the client tries again. Otherwise close one, raise the limit, or lower `maxSubscriptionMs` |
| 500, `TrpcModule: requirePermissions needs AuthModule.` in the log | The application does not import it | Import `AuthModule` |
| 503 in a subscription | The instance is shutting down | None: the client connects again |
| Any other | What the procedure threw | Below 500 the message says why; from 500 on, search the log for `tRPC call failed` |

## A gRPC call fails

These come from `/grpc`, with or without `HttpErrorsModule`. The trailers carry the `code` of the kit as the `reason` of an `ErrorInfo` in `grpc-status-details-bin`. An `RpcException` that keeps its own code has none.

| gRPC code | Cause | What to do |
|---|---|---|
| `INVALID_ARGUMENT` | 400 or 422: the schema rejected the message, or an exception with that status; the violations in a `BadRequest` | Fix the client |
| `UNAUTHENTICATED`, `PERMISSION_DENIED` | 401 or 403, such as a guard that returns `false`. With `AuthModule`, a bearer token that is missing or not valid, or a permission. A cookie does not count | Send what the guard asks for |
| `NOT_FOUND`, `ABORTED`, `FAILED_PRECONDITION` | 404, 409 or any other status below 500 | Below 500 the message says why. `ABORTED` can be tried again |
| `RESOURCE_EXHAUSTED` | 429, such as that of `RateLimitModule`, with the seconds to wait in the trailer `retry-after`; `Too many streams`, when the client has `maxStreams` open in this instance; a message over the size limit, or more than `maxPendingResponses` waiting for a slow client | Read the message, and wait if there is a `retry-after`. With too many streams, close one or raise the limit |
| `UNIMPLEMENTED` | 501, a method without a handler, health without `HealthModule`, or reflection that is off | Fix the client or the application |
| `UNAVAILABLE`, `DEADLINE_EXCEEDED` | 503 or 504, a server that is closing, or the deadline of the client | Try again |
| `INTERNAL` | Anything else, also a handler that answers `null`. | Search the log for `gRPC call failed` |

## A scrape fails

With `readers` and no `token`, `/metrics` answers 404 unless `allowAnonymous` is set: there is no route.

`/metrics` answers 401 without a body, also with `HttpErrorsModule`. `WWW-Authenticate: Bearer` means that no token came; with `error="invalid_token"`, that it is not the one of `MetricsModule`. Set the same one in `authorization.credentials` of Prometheus.

## Entries in the log

| Entry | Level | Meaning |
|---|---|---|
| `Request failed` | `error` | A request answered 500 or more (`src/http/problem-details.filter.ts`) |
| `Health check failed` | `warn` | One indicator failed one readiness check; `error` and `details` say why (`src/health/health.module.ts`) |
| `MCP tool failed` | `error` | A tool failed with a status of 500 or more; `tool` and `error` say which and why (`src/mcp/tool-server.ts`) |
| `GraphQL request failed` | `error` | An error of GraphQL with a status of 500 or more; `error`, `path` and `correlationId` say which and why (`src/graphql/format-errors.ts`) |
| `tRPC call failed` | `error` | A call of tRPC with a status of 500 or more, except one that its client cancelled and a subscription refused during the shutdown; `error`, `path` and `correlationId` say which and why (`src/trpc/trpc-endpoint.ts`) |
| `gRPC call failed` | `error` | A call failed with a status of 500 or more; `error`, `code`, `method` and `correlationId` say which and why (`src/grpc/log-failure.ts`) |
| `Metric readers could not be shut down` | `warn` | A reader or its exporter rejected its shutdown while the application closed; `error` says why, for the first one that failed (`src/metrics/metrics.module.ts`) |
| `Redis error` | `warn` | A queue or a worker lost Redis or could not reach it, once per outage, or another error of BullMQ; `queue` and `error` say which and why (`src/messaging/watch.ts`) |
| `Redis error` | `warn` | The rate limit lost Redis or a command failed, once per outage. It counts in memory meanwhile; `error` says why (`src/rate-limit/redis-counter.ts`) |
| `Redis error` | `warn` | `/jobs` lost Redis or could not reach it, once per outage and connection, or another error of BullMQ; `error` says why (`src/jobs/redis.ts`) |
| `PostgreSQL error` | `warn` | `/jobs` lost PostgreSQL or could not reach it, once per outage and schema, or another error of BullMQ, once until something works; `error` says why (`src/jobs/postgres.ts`). `schema "<prefix>" is not initialized` means that the migrations have not run |
| `Job completed` | `info` | A run finished well; `queue`, `id`, `attempt` and `durationMs` describe it (`src/jobs/job-runner.ts`) |
| `Job failed` | `error` | The same for a run that failed, with its `error`. It is tried again while it has attempts. Without `attempt`, the job stalled too many times and did not run |
| `Job stalled` | `warn` | The process that ran the job stopped in the middle, and the job runs again; `queue` and `id` find it |
| `Outbox relay failed` | `warn` | A pass of the relay failed; the entries stay pending for the next one (`src/messaging/messaging.module.ts`) |
| `Broken integration event` | `error` | A job is not an event. It stays among the failed jobs of BullMQ; `queue` and `jobId` find it |
| `Integration event will be delivered again` | `warn` | It could not be processed or dead lettered, or another run holds it; `eventId`, `name` and `error` say which and why |
| `Inbox claim could not be released` | `warn` | The event waits until its claim expires; `eventId` and `error` say which and why |
| `<message> error` | `error` | A command, a query or a batch of events failed (`ObservabilityBusMiddleware` of ddd-kit) |
| Any entry with `fields: "[unserializable fields]"` | That of the entry | Its fields could not be read (`src/logging/write.ts`) |
