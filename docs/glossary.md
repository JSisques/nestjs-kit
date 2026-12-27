---
title: Glossary
owner: JSisques
sources:
  - src/*/index.ts
  - src/*/tokens.ts
  - src/logging/logger.token.ts
verified: 88e4191
status: current
---

# Glossary

| Term | Meaning | Not to be confused with | In code |
|---|---|---|---|
| Port | An interface of ddd-kit that the application or a kit implements | A network port | `ILogger`, `IMetrics`, `IUnitOfWork` |
| Token | The symbol that injects a port, because an interface leaves nothing to inject by type at runtime | An authentication token | `LOGGER`, `COMMAND_BUS`, `METRICS` |
| Subpath | An entry point of the package, one per module | A route | `package.json:exports` |
| Execution context | Correlation id, causation id, user and tenant of what is being handled | `ExecutionContext` of NestJS, which describes the call of a handler | `currentExecutionContext()` of ddd-kit |
| Message | A command, a query or a domain event | A job of a queue | `Command`, `Query`, `DomainEvent` of ddd-kit |
| Correlation id | Identifies everything that one request causes | Causation id, trace id | `x-correlation-id` |
| Causation id | The id of the message that directly caused this one; `null` for a request | Correlation id | `causationId` |
| Command | Asks for a change; it has exactly one handler | Event | `@CommandHandler` |
| Query | Asks for data; it has exactly one handler | Command | `@QueryHandler` |
| Event | Says that something happened; it has any number of handlers | Command | `@EventHandler` |
| Bus middleware | Wraps every message of a bus | A middleware of NestJS or Express, which wraps a request | `commandMiddlewares` in `ICqrsOptions` |
| Observability | One log entry and two metrics for each `dispatch`, `ask` and `publish` | The logs that the application writes | `observability` in `ICqrsOptions` |
| Problem Details | The error format of RFC 9457 | The error body of NestJS | `ProblemDetailsFilter` |
| Code | Stable identifier of an exception, such as `INVALID_REQUEST` | The HTTP status, which is declared apart | `HttpErrorsModule.forFeature` |
| Standard Schema | A common interface of validation libraries | JSON Schema | `ProblemDetailsValidationPipe` |
| Criteria | The filters, order and page of a query | A schema | `@QueryCriteria`, `@CriteriaArg` |
| Health indicator | A provider that checks one dependency | A metric | `@HealthIndicator` |
| Liveness | Whether the process answers; an orchestrator restarts what fails it | Readiness | `/health/live` |
| Readiness | Whether the instance can take traffic; failing it does not ask for a restart | Liveness | `/health/ready` |
| Unit of work | Work whose changes are committed together or not at all | A database connection | `IUnitOfWork`, `UNIT_OF_WORK` |
| Outbox | Integration events stored with the data until a relay delivers them | The `EventBus`, which works inside one process | `IOutbox`, `OUTBOX` |
| Inbox | The ids of received messages, so a repeated one is not processed twice | A queue of incoming messages | `IInbox`, `INBOX` |
| Dead letter | An event that was given up, kept with its last error so it can be replayed | A failed job of a queue | `IDeadLetterQueue`, `DEAD_LETTER_QUEUE` |
| Integration event | A versioned event that crosses to other applications | A domain event, which stays in the process | `IntegrationEvent`, `@IntegrationEventHandler` |
| Job | An order for one worker, from another application or a schedule | An integration event, which every subscriber gets | `IJobContract`, `@QueueJob` |
| Relay | What sends the pending entries of the outbox | The publisher, which sends one event | `OutboxRelay` |
| Subscriber | An application that gets the events through a queue of its own | A handler of the `EventBus` | `relay.queues`, `consumer.queue` |
| Event store | The events of each aggregate, kept as streams from which it is rebuilt | The outbox, whose entries are deleted once sent | `IEventStore`, `EVENT_STORE` |
| Stream | The events of one aggregate, numbered by version | A stream of Node.js | `IEventStore.append`, `IEventStore.read` |
| Position | The place of a stored event among those of every stream | The version, its place in its own stream | `readAll`, `IStoredEvent` |
| Claim | Taking an outbox entry or a message id so that nobody else takes it | A claim of an authentication token | `claimPending`, `IInbox.claim` |
| Lease | How long a claim lasts when nothing ends it | A database lock | `leaseMs`, `inboxLeaseMs` |
| MCP | Model Context Protocol, with which an AI client lists and calls the tools of a server | An HTTP API for people or programs | `McpModule` |
| Tool | A command or query that an MCP client can call | A development tool | `@McpTool`, `IMcpTool` |
| Complexity | What a GraphQL operation costs, counted field by field before it runs | The time it takes | `maxComplexity` of `GraphqlModule` |
| Procedure | A query, a mutation or a subscription of a tRPC router | A route, which all of them share | `trpc.procedure` |
| Batch | Several calls of tRPC in one HTTP request | A batch of domain events in the `EventBus` | `maxBatchSize` |
| Subscription | A procedure that sends events while the client stays connected | A subscriber of integration events | `maxSubscriptions` |
| Metadata | The headers and trailers of a gRPC call | The metadata of a domain event | `Metadata` of grpc-js |
| Scrape | One reading of `/metrics` by Prometheus | A request of a client | `MetricsModule` |
| Trace | The spans of one operation, also across processes, with the time that each part took | A log, whose entries carry its id | `TracingModule` |
| Span | One timed part of a trace, such as the run of a handler | An entry of the log | `src/shared/tracing.ts` |
| Trace id | Identifies one trace. OpenTelemetry creates it | Correlation id, which a client can choose and which exists without OpenTelemetry | `trace_id` in the logs |
| Principal | The user and tenant that a token stands for | The execution context, which they fill | `IPrincipal`, `AUTHENTICATOR`, `setPrincipal`, `currentPrincipal` |
| Credential | What proves the user of a request, such as a session or a token, by the name that the application gives it | The principal, which it proves | `IAuthOptions.credentials`, `ICurrentPrincipal.credential` |
| Permission | A text that a route, a GraphQL resolver, a tRPC procedure or an MCP tool asks for and the `IAuthorizer` of the application grants or denies | A role, which only the application knows | `@RequirePermissions`, `requirePermissions`, `AUTHORIZER` |
