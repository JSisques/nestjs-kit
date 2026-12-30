---
title: Threat model (STRIDE)
owner: JSisques
sources:
  - src/context/**
  - src/logging/**
  - src/http/**
  - src/health/**
  - src/mikro-orm/**
  - src/typeorm/**
  - src/mcp/**
  - src/graphql/**
  - src/metrics/**
  - src/messaging/**
  - src/jobs/**
  - src/auth/**
  - src/rate-limit/**
  - src/shared/rate-limit.ts
  - src/tracing/**
  - src/shared/tracing.ts
  - src/trpc/**
  - src/grpc/**
  - src/shared/client-address.ts
  - src/shared/authenticate.ts
  - src/shared/bearer-token.ts
  - src/shared/describe-http-error.ts
  - src/shared/permissions.ts
  - src/shared/public.decorator.ts
  - src/shared/scoped-unit-of-work.ts
  - src/shared/sql-*.ts
  - src/shared/write-aggregate.ts
  - .github/workflows/publish.yml
  - .github/workflows/release-please.yml
  - renovate.json
verified: c55a88c
status: current
---

# Threat model

The kit runs inside an application, so it covers only what its own modules receive and reveal. `/mcp` authenticates with the `IAuthenticator` of the application, and `/metrics` with a token of its own. The other routes and the GraphQL resolvers are open unless the application imports `/auth`, which authenticates and authorizes with what the application provides. `/trpc` does not start without it unless the application says so. `/grpc` authenticates nobody without `/auth`. The probes of `/health` stay open either way: they are routes of the adapter, which no guard covers. No request is limited unless the application imports `/rate-limit`.

```mermaid
flowchart LR
    client(["Client"])
    subgraph app["Application with the kit"]
        modules["/context, /http, /health, /mcp, /graphql, /metrics, /auth, /rate-limit, /trpc, /grpc"]
        logging["/logging"]
        persistence["/mikro-orm, /typeorm"]
        messaging["/messaging, /jobs"]
    end
    db[("PostgreSQL")]
    redis[("Redis")]
    readers(["Readers of the log"])
    ci["GitHub Actions"]
    npm["npm registry"]
    client -->|"1. Headers, input and probes"| modules
    modules -->|"Errors and correlation id"| logging
    logging -->|"2. Log entries"| readers
    ci -->|"3. Publishes the package to"| npm
    npm -->|"Installed by"| app
    persistence -->|"4. Queries and stored payloads"| db
    messaging -->|"9. Events and jobs"| redis
```

## 1. Client → application

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | A client sends a header to act as another user | The context takes no user or tenant from headers; both are `null` (`executionContextFromHeaders` of ddd-kit) | `/auth` and `/mcp` fill them with what the `IAuthenticator` of the application returns. The application can also call `setPrincipal`, which trusts what it gets: call it only after authentication |
| Tampering | A client puts line breaks in `x-correlation-id` to forge log entries | Only 1 to 128 safe ASCII characters are accepted | None |
| Repudiation | A client reuses the correlation id of someone else to blur a trace | None: the client can choose the id | Never use it as proof of identity or as a unique key |
| Information disclosure | An error reveals a query or a host | From 500 on the `detail` is generic and `errors` is left out (`toProblemDetails`) | Below 500 the message of the exception is sent as it is: write those messages for the client |
| Information disclosure | A probe reveals hosts | Readiness sends only the name and status of each indicator (`HealthModule.runCheck`) | The names are public: do not put hosts in `name` |
| Denial of service | Repeated `GET /health/ready` calls the dependencies each time | Requests that overlap share one check (`HealthModule.checkReadiness`), and `timeoutMs` limits the wait | No cache for requests one after another, `/rate-limit` never limits the probes, a timed-out check that ignores its `AbortSignal` keeps running, and global guards do not apply. Keep the route off the public network |
| Denial of service | A client asks for a huge page | `maxPageSize` of `@QueryCriteria` | The type requires it, but accepts `Infinity`: use it only for a list that stays small |
| Elevation of privilege | A client filters by a private field | `parseCriteria` rejects any field or operator outside the `FilterFieldRegistry` | None |

## 2. Application → log

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Information disclosure | Credentials in a logged request | `authorization`, `cookie`, `set-cookie` and `rawHeaders` are redacted (`createPino`), and whole requests are summarized (`summarizeHttp`) | Other credential headers, such as `x-api-key`, are not: add them to `redact` |
| Information disclosure | A token in the query string | `ProblemDetailsFilter` logs the path without it, and so does the summary of a whole request (`summarizeHttp`) | The `referer` header of a whole request can hold the query string of another page, and its summary keeps the address of the client: add them to `redact` |
| Information disclosure | Personal data in a message | Observability never writes the content of a message | Exceptions are logged whole, with their own fields |
| Information disclosure | A password in the error of an indicator | It goes to the log, never to the client | The log holds it: restrict who can read the log |
| Repudiation | An entry is lost | None: `write` drops it when the destination fails, on purpose | Do not use this logger as an audit trail |

## 3. Repository → npm

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | A stolen npm token publishes a version | `publish.yml` uses OIDC and holds no npm token | None |
| Tampering | A compromised action or tool changes the package | Actions are pinned to a commit, and `publish.yml` to an exact version of Node.js, which brings npm. A person merges [their updates](../operations/release-and-publish.md#dependency-updates) | The install, the tests and the build run in the job that can publish to npm. So does pnpm, whose minor and patch updates Renovate merges on its own |
| Tampering | A malicious update of a dependency is merged | CI runs on each pull request. Renovate waits three days after each version, and a person merges the major ones | Renovate merges minor and patch updates on its own, and lock file maintenance without that wait. CI does not find malicious code that passes the tests |
| Elevation of privilege | The release token is misused | The [setup](../operations/release-and-publish.md) asks for a fine-grained token for this repository only | Its real scope is in the settings of GitHub and was not checked |

## 4. Application → PostgreSQL

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Tampering | SQL in a filter value or a message id | MikroORM escapes every value. `/typeorm` puts in the SQL only names of the entity metadata: values and JSON keys are parameters | None |
| Tampering | A write through an injected `Repository` or `EntityManager` of TypeORM is committed although its command fails | None: TypeORM does not know the transaction of the caller ([ADR-0021](../decisions/0021-typeorm-writes-through-the-manager-of-the-unit-of-work.md)) | Write through `unitOfWork.manager` or the repositories of the kit |
| Tampering | A client sends the id of a child of another aggregate, to take it over | `/typeorm` rejects it before it writes anything (`AggregateTree.claimNewChildren`). `/mikro-orm` inserts it as a new row, and its primary key rejects it | In `/mikro-orm` the error is `UniqueConstraintViolationException`, which aborts the transaction |
| Information disclosure | A client filters by a private column or relation | `parseCriteria` accepts only the fields of the `FilterFieldRegistry` | `MikroOrmReadRepository` and `TypeOrmReadRepository` accept any property of the entity: build a `Criteria` from client input only through the registry |
| Information disclosure | Personal data read from the database, a backup or the statement log of PostgreSQL | None: events, of the outbox and of the event store, inbox values and the errors of dead letters, with their stack and causes, are stored in clear | Do not put secrets in payloads or error messages, and restrict who can read the tables |
| Denial of service | The inbox grows with every message id | `prune` deletes the old rows, but the kit never calls it | Call `prune` periodically, with a date older than any message that can still arrive |
| Denial of service | A long command that has appended to the event store holds back every other append | None: appends run one at a time | Keep those commands short, and append last |
| Denial of service | The dead letter table grows with every message that fails | None: entries stay until they are removed | Watch the table, and replay or remove its entries |
| Spoofing | A message with a forged id marks a real one as processed | None: the inbox trusts the id | Consume only from trusted sources |

The connection, its credentials and TLS belong to the MikroORM or TypeORM configuration of the application.

## 5. MCP client → application

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | A client calls a tool without a token | 401 before any tool runs, and the application does not start without an `IAuthenticator` | `allowAnonymous` turns this off on purpose |
| Spoofing | A token issued for another service is used here | None in the kit: it does not read tokens | Check the audience, issuer and expiry in the `IAuthenticator` |
| Spoofing | A web page reaches an internal server through DNS rebinding | Any `Origin` outside `allowedOrigins` answers 403 | None |
| Tampering | The arguments do not follow `inputSchema` | None: the schema only informs the client | Validate in `createMessage`, with `validateInput` |
| Tampering | A text that the model reads makes it call a tool | None: the server cannot tell | Offer only tools that the user may run, and declare their permissions with `@RequirePermissions` |
| Information disclosure | The error of a tool reveals a host | From 500 on the message is generic (`toMcpErrorResult`), and the cause goes to the log | Below 500 the message is sent as it is |
| Denial of service | Many calls | The body limit of NestJS, and one call per request: a batch answers 400 | Import `/rate-limit`: all of `/mcp` shares the general limit |
| Elevation of privilege | A user calls a tool that they may not run | `@RequirePermissions` on the tool: the `IAuthorizer` is asked before it runs, an anonymous call is refused, and the application does not start without an `IAuthorizer` | A tool without it is callable by any authenticated user |
| Information disclosure | A user sees the tools that they may not run | None: `tools/list` shows the name, description and schema of every tool | Put nothing private in them |

## 6. Prometheus → application

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Information disclosure | Anyone reads which commands exist and how often they fail | 401 without the token. Without one there is no route, and without `readers` either the application does not start | `allowAnonymous` turns this off on purpose: use it only on a private network |
| Information disclosure | The token is guessed from the time of the answer | It is compared in constant time | None for a weak token: use a long random one |
| Information disclosure | Anyone reads which routes exist and how they are used | Behind the same token. The route is the template, never the URL | `http: false` leaves them out |
| Information disclosure | Anyone reads the CPU, memory and load of the process | Behind the same token | `process: false` leaves them out |
| Information disclosure | Personal data in a tag | None: tags are served as they are | Do not put user data in tags |
| Denial of service | A tag with an id creates one series per value | OpenTelemetry limits each metric to 2000 combinations of tags and groups the rest | Use tags with few values |
| Information disclosure | The metrics leave to the destination of a reader | Only the `readers` that the application passes; none by default | The kit does not protect that connection: use TLS and the credentials of the destination in the exporter |
| Denial of service | Repeated scrapes | Without the token nothing is serialized | `/rate-limit` never limits `/metrics`, and global guards do not apply |

## 7. GraphQL client → application

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | A client runs a query without a token | With `/auth`, 401 in every query and mutation that is not `@Public()`, which does not run. Without it, none: the module authenticates nobody | Import `/auth`, or add the guards of the application to the resolvers |
| Denial of service | A huge or deep query, or many aliases | `maxComplexity`, required, refuses it before any resolver. Above 10000 nodes it is not counted and not run | A field costs 1 unless `complexity` says otherwise, and introspection is free. `/rate-limit` limits how many requests a client sends |
| Denial of service | A huge page | `maxPageSize` of `@CriteriaArg` | The type requires it, but accepts `Infinity`: use it only for a list that stays small. The limit counts the page only if the `complexity` of the field does |
| Denial of service | One request with many operations | `allowBatchedHttpRequests` of Apollo is off by default | If you turn it on, the limit is per operation, not per request |
| Elevation of privilege | A user reads a field of an object that needs a permission | The application does not start if `@RequirePermissions` is on a `@ResolveField` whose guards are off | It covers only `@RequirePermissions` on `@ResolveField`, and only with `GraphqlModule` of the kit. A plain `@Field` has no guard, and `@UseGuards` on a `@ResolveField` is still ignored without `fieldResolverEnhancers: ['guards']` |
| Elevation of privilege | A client filters or sorts by a private field | `@CriteriaArg` rejects any field or operator outside the `FilterFieldRegistry` | It covers only the `criteria` argument |
| Information disclosure | An error reveals a query or a host | From 500 on the message is generic, and no stacktrace is sent | Below 500 the message is sent as it is. `includeStacktraceInErrorResponses: true` sends the stacks |
| Information disclosure | A client reads the schema or uses GraphiQL | Off when `NODE_ENV` is `production` (defaults of Apollo and NestJS) | Elsewhere both are on: set `introspection` and `graphiql` in a public environment |

## 8. Client → routes and resolvers behind `/auth`

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | A request without a valid credential | 401 before the route or resolver runs, on every one that is not `@Public()` | The kit does not read credentials: check signature, audience, issuer and expiry in each `IAuthenticator` |
| Spoofing | The token of the MCP is used on the web, or the session on `/mcp` | Each credential goes only to its own `IAuthenticator`, and `/mcp` never reads cookies | Make each one reject the tokens of the others |
| Spoofing | Another site sends a request with the cookie of the user (CSRF) | None | Set `SameSite`, `HttpOnly` and `Secure` on the cookie, and change nothing in a `GET` |
| Information disclosure | The answer tells why a credential or a permission failed | The messages of the 401 and the 403 are always the same | None |
| Denial of service | Many requests with invalid credentials reach the `IAuthenticator` | One call per request, also with many GraphQL fields | Import `/rate-limit`, which limits before authentication |
| Spoofing | A message reaches a microservice added with `connectMicroservice` | None: NestJS runs no global guard there | Set `inheritAppConfig`, which rejects what is not `@Public()`, or authenticate in the application. `connectGrpc` runs the global guards, and `/auth` authenticates its calls ([section 14](#14-grpc-client--application)) |
| Elevation of privilege | A route is forgotten | It needs a credential by default | It needs no permission: declare them with `@RequirePermissions` |
| Elevation of privilege | `@RequirePermissions` without an `IAuthorizer`, or on a `@Public()` route | 500 and 401: the route stays closed | None |
| Elevation of privilege | A user reads the order of another user | None: permissions do not know about resources | Check the owner in the handler |

## 9. Application ↔ Redis, or the PostgreSQL of `/jobs`

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | Whoever writes to Redis sends an event with any tenant and correlation id | None: the consumer trusts its queue | Require a password and TLS in `connection`, and keep Redis off public networks |
| Tampering | A job carries a payload that does not follow the contract | The envelope is checked, and the payload against the schema of the contract | The schema does not prove who sent it |
| Tampering | Whoever writes to Redis asks for a job of `/jobs`, with any data | The data is checked when the job has a `schema` | Give every job one, and do not take a job as proof of who asked for it |
| Tampering | A job reuses the id of a real event, so the real one is dropped | None: the inbox trusts the id | Consume only from trusted sources |
| Information disclosure | Anyone reads the events in Redis, its dumps or a dashboard | None: jobs are stored in clear | Do not put secrets in payloads |
| Information disclosure | Failed jobs keep their data and error text for good | `/jobs` keeps the last 1000 failed ones of each queue. `/messaging`, all of them | Delete them once they are not needed |
| Information disclosure | The log holds the error of a handler or of Redis | It goes only to the log | Restrict who can read the log |
| Information disclosure | An error of `/jobs` shows the URL of Redis, its password or the data of a job | Only the message of an error of Redis is kept (`withoutCommand`), and an invalid `url` is refused without showing it | The message can have the host and the port |
| Tampering | A job carries the `traceContext` of another trace, and its spans appear there | An invalid one is ignored, and so is any baggage in it | Consume only from trusted sources |
| Denial of service | Redis deletes jobs when its memory is full | None in the kit: BullMQ only warns | Set `maxmemory-policy noeviction` |
| Denial of service | A subscriber is down and its queue grows | None | Watch the length of the queues |
| Denial of service | Requests pile up while Redis is down or silent | `/jobs` refuses to publish at once, or after 2 seconds | None |
| Information disclosure | An error of `/jobs` shows the URL of PostgreSQL, its password or the data of a job | The same: only the message is kept, and an invalid `url` is refused without showing it | The message can have the user, the host and the schema |
| Tampering | With the `postgres` backend, whoever writes to the schema of a `prefix` asks for its jobs | The same as with Redis: the `schema` of the job | Give each application its own user, and to the schema of another one only what publishing needs |
| Elevation of privilege | The user of the application changes the tables of BullMQ | The module never runs the migrations | Run them in the deployment, with another user |
| Denial of service | A job that can never be processed comes back every 5 seconds | A failing handler makes a dead letter instead. A broken envelope fails at once | Watch the log for `Integration event will be delivered again` |

## 10. Client → rate limit of `/rate-limit`

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | A client writes `X-Forwarded-For` to look like another one | The header is read only if the application trusts its proxy | Trust only your proxy. Behind one that is not trusted, every client shares its address and one count |
| Spoofing | A client changes a value that `key` reads, to get a new count each time | An `UnauthenticatedException` counts by IP address | Return a key only from verified input |
| Denial of service | A client with many IPv6 addresses | An IPv6 counts by its /64 | A client with many /64 or IPv4 addresses has a count for each. A limit of the network is still needed |
| Denial of service | Many requests with invalid tokens make `key` verify each one | After `limit` invalid credentials in a window, the address is refused before `key` runs | The requests in flight at once are all verified. Verify without a query when you can, as with a signed token |
| Spoofing | A client guesses credentials until one is valid | The same: a valid one is refused too, until the window ends | A client with many addresses has a count for each |
| Denial of service | Many clients fill the memory | Up to 100 000 counts; the oldest is dropped | Whoever creates that many can reset the counts of others |
| Denial of service | Someone locks out the users behind one address | None: they share its count, and that of its invalid credentials | A verified `key` keeps the requests of others apart, but not their invalid credentials. Raise the limit |
| Denial of service | Redis is down | Each instance counts in memory, and no request waits for more than `commandTimeout` | The limit is then per instance |
| Denial of service | Redis takes connections and answers nothing | After 500 ms the connection is dropped (`socketTimeout`), and requests count in memory without waiting | Watch `Redis error` |

## 11. Application ↔ Redis of `/rate-limit`

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Tampering | Whoever writes to Redis resets a count, or blocks a client | None | Require a password and TLS in `redis`, and keep Redis off public networks |
| Information disclosure | Anyone reads the addresses or users in Redis | The keys are hashes, and the values counts | A hash of an address or a short id can be guessed |
| Tampering | Two applications on one Redis share a count | None: the key does not name the application | Set a `keyPrefix` for each |
| Information disclosure | The log holds the error of Redis | It goes only to the log | Restrict who can read the log |

## 12. Application → destination of the traces of `/tracing`

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Information disclosure | A span reveals a payload, a header or a token | The spans of the kit have only the class of the handler and the name of the error | The spans of other instrumentations are not of the kit: look at what each one records |
| Information disclosure | The instrumentation of `pg` or HTTP exports a value of a query: MikroORM writes them in the text of the SQL, a filter goes in the URL, and PostgreSQL quotes them in its errors | `PrivateDataRemover` masks the statement, and removes the query strings and the message of the status | The application has to add it to its SDK. It does not clean the path of the URL, the events or other attributes, and it needs `onEnding`, which is experimental in OpenTelemetry |
| Information disclosure | The baggage of OpenTelemetry ends in the outbox and in Redis | It is left out of `traceContext` | None |
| Information disclosure | The traces leave through an open network | None: the kit sends nothing. The exporter of the application does | Use TLS and the credentials of the destination in the exporter |
| Tampering | A client sends a `traceparent` to join or force a trace | None in the kit: the HTTP instrumentation reads it | Never use a trace id as proof of identity. Drop the header in the proxy if clients must not set it |

## 13. tRPC client → application

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | A client calls a procedure without a credential | 401 before the procedure and its input run, on every `trpc.procedure`. The application does not start without `/auth` | `allowAnonymous` without `/auth` turns this off on purpose |
| Spoofing | A procedure is built with another `initTRPC`, which knows nothing of the guard | The application does not start | None |
| Spoofing | Another site calls a mutation with the cookie of the user (CSRF) | A mutation needs `POST` with `application/json`, which a form cannot send and which needs a preflight. Forms and binary bodies answer 415 | A CORS configuration that accepts any origin with credentials removes it. A query runs with `GET`: change nothing in it |
| Elevation of privilege | A user calls a procedure that they may not run | `requirePermissions` asks the `IAuthorizer` before what comes after it, and the permissions of a base procedure are kept | A procedure without it is callable by any authenticated user |
| Elevation of privilege | A subscription stays open after its token expires or is revoked | It ends after `maxSubscriptionMs`, and the client is authenticated again | Up to that time the client still gets its events: lower it for private data |
| Denial of service | One request carries hundreds of calls | `maxBatchSize`, required, refuses it before any procedure | `/rate-limit` counts requests: a client can send its limit times `maxBatchSize` calls |
| Denial of service | A client opens subscriptions without end | `maxSubscriptions`, required, for each user or IP address | It is per instance. A client with many addresses has a count for each in the public procedures |
| Denial of service | A query returns a generator that never ends | It is stopped when the client leaves | It has no limit of time or number: use a subscription |
| Information disclosure | An error reveals a query or a host | From 500 on the message is generic, and no stack is sent in any environment | Below 500 the message is sent as it is |
| Information disclosure | An input ends in the metrics or the traces | The metrics have the template of the route, and the spans the name of the procedure | The input of a query travels in the URL, so a proxy can log it. The span of the HTTP instrumentation has it too, without `PrivateDataRemover` |

## 14. gRPC client → application

| Threat | Example | Mitigation in place | Gap / action |
|---|---|---|---|
| Spoofing | A client calls a method without a credential | The global guards of the application run. With `/auth`, a method that is not `@Public()` runs only with a valid bearer token and its permissions | Without `/auth` or another guard every method is open |
| Spoofing | A page makes the browser of a user call the port with their cookie | `/auth` reads no cookie in gRPC | None |
| Elevation of privilege | A stream goes on after its credential expires or is revoked | The credential is checked when the stream opens | Close long streams in the application |
| Spoofing | A client sends metadata to act as another user or tenant | The context takes no user or tenant from metadata; both are `null` (`executionContextFromHeaders` of ddd-kit) | A guard that calls `setPrincipal` must verify what it reads |
| Tampering | The traffic is read or changed on the way | None by default: the port is plain text | Pass `credentials`, or add TLS in a proxy or a mesh |
| Tampering | A message does not follow the rules of the application | The `.proto` file gives the types, and `@Payload({ schema })` is checked by the global pipe | Without a schema and a pipe, nothing else checks it |
| Repudiation | A call leaves no trace | Failures from 500 on are logged once, with their correlation id | `/metrics` counts the calls without saying who made them. The kit does not log a call that succeeds |
| Information disclosure | An error reveals a query or a host | From 500 on the message is generic, also for an `RpcException` with `INTERNAL`, `UNKNOWN`, `DATA_LOSS` or only a text | Below 500, and in an `RpcException` with another code, the message is sent as it is |
| Information disclosure | A client lists the services and messages | Reflection is off by default | It needs no credentials: keep `reflection` off in a public environment |
| Information disclosure | Anyone asks the health of the application | Only a serving status, without the indicators | It needs no credentials, also with `/auth` |
| Denial of service | Many calls, or many health checks | Health checks that overlap share one run, and one timer serves every `Watch`. `/rate-limit` counts the calls with the HTTP requests, before their message is read | Without `/rate-limit` there is no limit. Health and reflection have none, and `Check` calls the dependencies. Behind a proxy every client has its address: set a `key` |
| Denial of service | Many open streams, or a client that does not read | `maxPendingResponses` of NestJS fails a call with too many answers waiting. The size limits of grpc-js apply to each message. A connection has up to 100 calls open. `maxStreams` limits the open streams of each user or IP address, over all of their connections | It is optional and per instance. It does not count the streams of a client with one answer. The connections have no limit: set one at the network |
| Denial of service | A stream that never ends holds the shutdown | It is cut after `gracePeriod` | The HTTP server waits for it too |
