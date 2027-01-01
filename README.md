# @jsisques/nestjs-kit

[![ci](https://github.com/JSisques/nestjs-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/JSisques/nestjs-kit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@jsisques/nestjs-kit)](https://www.npmjs.com/package/@jsisques/nestjs-kit)
[![license](https://img.shields.io/github/license/JSisques/nestjs-kit)](LICENSE)

NestJS modules for the parts every application repeats: logging, CQRS, HTTP errors, health checks, persistence, MCP tools, GraphQL, metrics, messaging, authentication, rate limiting, tracing, tRPC, gRPC, background jobs. It complements [`@jsisques/ddd-kit`](https://github.com/JSisques/ddd-kit): ddd-kit defines the contracts without a framework, and this kit connects them to NestJS.

> **Status:** `0.x`. A minor release may break the API, and the [changelog](CHANGELOG.md) says so. The [roadmap](ROADMAP.md) lists what comes next.

## Install

```sh
npm install @jsisques/nestjs-kit @jsisques/ddd-kit
```

`/logging` also needs `pino`, `/mikro-orm` needs `@mikro-orm/core` and `@mikro-orm/postgresql`, `/typeorm` needs `typeorm`, `/mcp` needs `@modelcontextprotocol/sdk`, `/graphql` needs `@nestjs/graphql`, `@nestjs/apollo`, `@apollo/server`, `graphql`, `graphql-query-complexity` and the Apollo integration of your adapter, `/metrics` needs `@opentelemetry/api`, `@opentelemetry/sdk-metrics` and `@opentelemetry/exporter-prometheus`, the `redis` backends of `/messaging` and `/jobs` need `bullmq` and `ioredis`, the `postgres` one of `/jobs` needs `bullmq` and `pg`, `/rate-limit` needs `ioredis` only with its `redis` option, `/tracing` needs `@opentelemetry/api`, `/trpc` needs `@trpc/server`, and `/grpc` needs `@nestjs/microservices`, `@grpc/grpc-js` and `@grpc/proto-loader`. See the [requirements](#requirements).

## Which kit does a piece belong to?

| The piece | Goes in |
|---|---|
| Works without NestJS: a port, a base class, a pure function | `ddd-kit` |
| Needs a NestJS module, decorator, guard, filter, pipe or interceptor | `nestjs-kit` |
| Connects a ddd-kit port to a library that NestJS applications share (TypeORM, Kafka...) | `nestjs-kit`, in its own subpath |
| Knows about one product | The application |

## Modules

Each module is a subpath, so an application installs only the libraries of the modules it imports.

| Subpath | What it does | Release |
|---|---|---|
| `/context` | Opens the execution context of each request, with its correlation id | `0.1.0` |
| `/logging` | Binds the `ILogger` port and adds the correlation id of the request to each entry | `0.1.0` |
| `/cqrs` | Registers the command, query and event buses of ddd-kit, finds their handlers and applies the middlewares | `0.1.0` |
| `/clock` | Binds the `IClock` port to the clock of the system, which a test can replace | Next |
| `/http` | Turns exceptions into Problem Details (RFC 9457) and validates input with Standard Schema | `0.1.0` |
| `/health` | Serves liveness and readiness from the health indicators of the application | `0.1.0` |
| `/mikro-orm` | Runs each command in a MikroORM transaction on PostgreSQL, stores aggregates and views, and provides the outbox, the inbox, the event store and the dead letter queue. Also applies the migrations | `0.2.0`; the event store and the dead letter queue, next |
| `/typeorm` | Runs each command in a TypeORM transaction on PostgreSQL, stores aggregates and views, and provides the outbox, the inbox, the event store and the dead letter queue | Next |
| `/mcp` | Serves commands and queries as MCP tools, with the token of each request authenticated | Next |
| `/graphql` | Runs `@nestjs/graphql` on Apollo with criteria inputs, the errors of the kit and a complexity limit | Next |
| `/metrics` | Records the `IMetrics` of ddd-kit and serves it to Prometheus, behind a token | Next |
| `/messaging` | Sends the outbox to a queue for each subscriber and handles the events of one, with the backend that you choose: BullMQ on Redis | Next |
| `/jobs` | Runs background jobs, on request or on a schedule, and publishes them, with the backend that the application chooses: BullMQ on Redis or PostgreSQL, or its own | Next |
| `/auth` | Asks each route, GraphQL resolver and gRPC method for a credential and its permissions, and tells which credential was used | Next |
| `/rate-limit` | Limits the requests of each client over REST, GraphQL, tRPC, MCP and gRPC, in memory or Redis | Next |
| `/tracing` | Adds the handlers of commands, queries and events and the jobs to the OpenTelemetry traces, across the outbox and the queues, and their ids to the logs | Next |
| `/trpc` | Serves tRPC routers that are providers, with the errors, the authentication and the limits of the kit | Next |
| `/grpc` | Serves the gRPC methods of controllers with the context, the errors, the health, the authentication and the limits of the kit | Next |

## `/context`

Import `ContextModule` once, in the root module:

```ts
import { ContextModule } from '@jsisques/nestjs-kit/context';

@Module({ imports: [ContextModule] })
export class AppModule {}
```

Each request then runs inside its execution context, which `currentExecutionContext()` of `@jsisques/ddd-kit/application` returns. The correlation id is the `x-correlation-id` header, else the trace id of `traceparent`, else a new one, and the response carries it in `x-correlation-id`.

It covers every request, including one that matches no route or whose body cannot be parsed.

### User and tenant

Both are `null` until the application sets them: no header can. Call `setPrincipal` once the request is authenticated, such as in a guard:

```ts
import { setPrincipal } from '@jsisques/nestjs-kit/context';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly sessions: SessionAuthenticator) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { headers } = context.switchToHttp().getRequest<{ headers: IncomingHttpHeaders }>();
    const principal = await this.sessions.authenticate(headers.authorization ?? '');
    setPrincipal(principal);
    return true;
  }
}
```

[`/auth`](#auth) has a guard that does this. It takes the `IPrincipal` of ddd-kit, `{ userId, tenantId }`, and optionally the name of the `credential`. From then on, `currentExecutionContext()` returns them to the rest of the request, and to the handlers of the commands, queries and events that it sends. What was sent before keeps `null`.

Only pass what you have verified: `setPrincipal` checks nothing. It throws outside a request, and in the handler of a command, query or event, whose user is already decided.

## `/logging`

It writes through [pino](https://getpino.io), which the application installs (`pino@^10`).

```ts
import { LoggingModule } from '@jsisques/nestjs-kit/logging';

@Module({ imports: [ContextModule, LoggingModule.forRoot({ level: 'debug' })] })
export class AppModule {}
```

`forRootAsync({ imports, inject, useFactory })` takes the options from a factory. The module is global and provides the `ILogger` of ddd-kit under the `LOGGER` token:

```ts
constructor(@Inject(LOGGER) private readonly logger: ILogger) {}
```

To send the logs of NestJS through the same logger:

```ts
const app = await NestFactory.create(AppModule, { bufferLogs: true });
app.useLogger(app.get(NestPinoLogger));
```

| Option | Default | What it does |
|---|---|---|
| `level` | `info` | Lowest level written |
| `redact` | none | [Paths](https://getpino.io/#/docs/redaction) hidden besides the default ones |
| `destination` | standard output | A pino destination stream |

Entries written while a request or a message is handled carry its `correlationId`; for requests, import `ContextModule`. With [`/tracing`](#tracing), those written inside a trace also carry its `trace_id` and `span_id`.

The `authorization`, `cookie` and `set-cookie` headers are hidden at the top level of the fields, in `headers` and in `<any field>.headers`, such as `req.headers`. The `rawHeaders` list of a Node request is hidden too, at the top level and in `<any field>.rawHeaders`. A whole request or response of an HTTP/1 server, with Node, Express or Fastify, is written as a summary when it is the logged object or a top-level field: a request with its id, if it has one, method, URL without the query string, headers, and the address and port of the client (`remoteAddress` and `remotePort`), and a response with its status and headers. To hide the address, add `req.remoteAddress` and `req.remotePort` to `redact`, or `remoteAddress` and `remotePort` when the request is the logged object. A `referer` header can hold the query string of another page: add `req.headers.referer`, or `headers.referer` when the request is the logged object, to hide it. Outgoing requests and HTTP/2 objects are not summarized. Headers are hidden only in those places, and only with lower-case names, as Node delivers them: add a path to `redact` for anything else.

## `/cqrs`

It provides the command, query and event buses of ddd-kit and registers their handlers. It does not use `@nestjs/cqrs`.

```ts
import { CqrsModule } from '@jsisques/nestjs-kit/cqrs';

@Module({ imports: [ContextModule, CqrsModule.forRoot()] })
export class AppModule {}
```

Mark each handler with `@CommandHandler`, `@QueryHandler` or `@EventHandler` and list it in the `providers` of any module; it needs no `@Injectable()`. TypeScript rejects a class that cannot handle the message.

```ts
@CommandHandler(CreateOrder)
export class CreateOrderHandler implements ICommandHandler<CreateOrder> {
  constructor(private readonly orders: OrderRepository) {}

  readonly execute = async (command: CreateOrder) => { /* ... */ };
}

@EventHandler(OrderCreated, OrderPaid)
export class AuditOrder implements IEventHandler<OrderCreated | OrderPaid> {
  readonly handle = async (event: OrderCreated | OrderPaid) => { /* ... */ };
}
```

The buses are injected with the `COMMAND_BUS`, `QUERY_BUS` and `EVENT_BUS` tokens:

```ts
constructor(@Inject(COMMAND_BUS) private readonly commands: ICommandBus) {}
```

The handlers are registered when the application starts and can be used from `onApplicationBootstrap`. A second handler for a command or query stops the start, and so does a handler that is transient or request-scoped, directly or through a dependency. Handlers are singletons: they read the user and the correlation id from the execution context, with `currentExecutionContext()`. The user is `null` unless the application [sets it](#user-and-tenant).

| Option | Default | What it does |
|---|---|---|
| `observability` | `true` | Logs and measures every message |
| `commandMiddlewares` | none | Tokens of your providers that wrap every `dispatch`, in the order given |
| `queryMiddlewares` | none | The same for every `ask` |
| `eventMiddlewares` | none | The same for every `publish`, around the whole batch |

Observability wraps the middlewares of the application. It writes one `info` entry per message, or `error` for any failure, with the message name, correlation id, outcome and duration, and never the content of the message. It writes through the `ILogger` under `LOGGER`, which `LoggingModule` provides; an application with its own logger provides that token, also exported by `/cqrs`. Without one it uses the `ConsoleLogger` of ddd-kit, so pino is not needed. To record metrics, import [`MetricsModule`](#metrics) or provide your own `IMetrics` under `METRICS`; without it none are recorded.

## `/clock`

It provides the `IClock` of ddd-kit, so the code that needs the time does not read it from the system. Import `ClockModule` once, in the root module:

```ts
import { ClockModule } from '@jsisques/nestjs-kit/clock';

@Module({ imports: [ClockModule] })
export class AppModule {}
```

The module is global and has no options. Any provider injects the port with the `CLOCK` token:

```ts
constructor(@Inject(CLOCK) private readonly clock: IClock) {}
```

To use a fixed time in a test, replace it with the `FixedClock` of ddd-kit:

```ts
import { FixedClock } from '@jsisques/ddd-kit/infrastructure';

const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(CLOCK)
  .useValue(new FixedClock(new Date('2026-01-01T00:00:00Z')))
  .compile();
```

It changes only what injects `CLOCK`: the durations that [`/cqrs`](#cqrs) records are still real.

## `/http`

It answers every failed request with [Problem Details](https://www.rfc-editor.org/rfc/rfc9457) (`application/problem+json`), validates input and reads a `Criteria` from the query string. It works on Express and Fastify.

```ts
import { HttpErrorsModule } from '@jsisques/nestjs-kit/http';

@Module({ imports: [ContextModule, HttpErrorsModule.forRoot(), OrdersModule] })
export class AppModule {}

@Module({ imports: [HttpErrorsModule.forFeature({ ORDER_NOT_FOUND: 404 })] })
export class OrdersModule {}
```

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `statuses` | those of ddd-kit | HTTP status of each exception code |
| `typeFor` | none | Builds the `type` URI from the code; without it, `type` is `about:blank` |

`forFeature` takes the statuses of a feature module. `forRoot` and `forFeature` may override a status that ddd-kit ships; two declarations that give one code different statuses stop the start.

| What was thrown | Status | `code` | `detail` |
|---|---|---|---|
| Domain or application exception | Declared for its code, else 500 | Its code | Its message |
| `HttpException`, route not found | Its own | Name of the status, such as `NOT_FOUND` | Its message; a list of messages goes in `errors` |
| Malformed JSON, body too large | 400, 413 | Name of the status | Message of the parser |
| Anything else | 500 | `INTERNAL_ERROR` | Generic |

From 500 on, the `detail` is generic and there are no `errors`, and the error is logged once with its `code`, `status`, method and path, through the `ILogger` under `LOGGER` (also exported by `/http`) or else the `ConsoleLogger` of ddd-kit, so pino is not needed. `instance` is the path of the request without its query string.

### Validation

Give the decorator a [Standard Schema](https://standardschema.dev), and the handler gets its output:

```ts
@Post()
create(@Body({ schema: CreateOrderSchema }) body: CreateOrder) {}
```

A rejected request answers 400 with `code` `INVALID_REQUEST` and every issue in `errors`: a JSON `pointer` for the body, the `parameter` name for the query and the path parameters. An issue also has the `code` of the schema library, if it gives one, as Zod and ArkType do. `forRoot` applies `ProblemDetailsValidationPipe` to the whole application.

### Filters and pagination

`@QueryCriteria` gives the handler the `Criteria` that `parseCriteria` of ddd-kit reads from the query string (`filter[name][eq]=fern&sort=-name&page=2&pageSize=10`):

```ts
const plantCriteria: IParseCriteriaOptions = {
  fields: new FilterFieldRegistry({ name: 'string', height: 'number', plantedAt: { type: 'date', operators: ['gte', 'lte'] } }),
  defaultPageSize: 20,
  maxPageSize: 100,
};

@Get()
list(@QueryCriteria(plantCriteria) criteria: Criteria) {}
```

Declare each field by its type: `string`, `number`, `boolean` or `date`. The type gives the operators that the field accepts and converts the text of its values, so `filter[plantedAt][gte]=yesterday` answers 400 with an issue in `errors` whose code is `NOT_A_DATE`. Use `{ type, operators }` to accept fewer operators. A field declared only with a list of operators still works, and takes its type from `fieldTypes`.

`defaultPageSize` and `maxPageSize` are required, so every request is paginated: one that names no page gets the first, with `defaultPageSize` items. For a list without a limit, set `maxPageSize: Infinity`.

## `/health`

It serves liveness and readiness from the health indicators of the application. It works on Express and Fastify.

```ts
import { HealthModule } from '@jsisques/nestjs-kit/health';

@Module({ imports: [ContextModule, HealthModule.forRoot(), OrdersModule] })
export class AppModule {}

const app = await NestFactory.create(AppModule);
app.enableShutdownHooks();
```

Mark each indicator with `@HealthIndicator()` and list it in the `providers` of any module; it needs no `@Injectable()`. TypeScript rejects a class that does not implement `IHealthIndicator`.

```ts
@HealthIndicator()
export class DatabaseIndicator implements IHealthIndicator {
  readonly name = 'database';

  constructor(private readonly database: Database) {}

  async check(): Promise<IHealthResult> {
    await this.database.ping();
    return { status: 'healthy' };
  }
}
```

The indicator of the database is already written for [`/mikro-orm`](#mikro-orm) and [`/typeorm`](#typeorm): turn it on with their `health` option.

A repeated name stops the start, and so does an indicator that is transient or request-scoped, directly or through a dependency.

| Route | What it answers |
|---|---|
| `GET /health/live` | Always 200 `{"status":"healthy"}`, without running any indicator: an orchestrator restarts what fails it, and a dependency that is down is no reason to restart |
| `GET /health/ready` | Runs every indicator: 200, or 503 when one is unhealthy, throws or does not answer in time, with the `status` of each |

Probes that overlap share one check. Nothing is kept once it ends, so the next probe runs a new one.

**Keep readiness off the public network.** It has no guard or rate limit, and each check calls your dependencies.

The answer says which dependency fails and nothing else. Each failing indicator writes one `warn` entry per readiness check with its `indicator`, `details` and `error`, through the `ILogger` under `LOGGER` (also exported by `/health`) or else the `ConsoleLogger` of ddd-kit, so pino is not needed.

The routes belong to the HTTP adapter, not to a controller: the global prefix, the versioning, and the global guards, interceptors and pipes do not apply to them.

When the shutdown starts, readiness answers 503 `{"status":"unhealthy","indicators":{}}` without running any indicator, and liveness keeps answering 200. Call `app.enableShutdownHooks()` so that a signal starts that shutdown. The server stops accepting connections when the shutdown hooks end, so with a fast shutdown a probe may never see the 503. With the `return503OnClosing` option of NestJS, both probes get the 503 of NestJS instead.

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `livePath` | `/health/live` | Path of liveness |
| `readyPath` | `/health/ready` | Path of readiness |
| `timeoutMs` | `5000` | Time each indicator has to answer |

## `/mikro-orm`

It implements the unit of work, the repositories, the outbox, the inbox, the event store and the dead letter queue of ddd-kit with [MikroORM](https://mikro-orm.io) 7 on PostgreSQL. The application installs `@mikro-orm/core`, `@mikro-orm/postgresql` and `@mikro-orm/nestjs`, and configures MikroORM itself; leave `allowGlobalContext` off.

```ts
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { CqrsModule } from '@jsisques/nestjs-kit/cqrs';
import {
  ENTITY_MANAGER_MIDDLEWARE,
  MikroOrmPersistenceModule,
  UNIT_OF_WORK_MIDDLEWARE,
} from '@jsisques/nestjs-kit/mikro-orm';

@Module({
  imports: [
    ContextModule,
    MikroOrmModule.forRoot({ driver: PostgreSqlDriver, clientUrl, entities }),
    MikroOrmPersistenceModule.forRoot(),
    CqrsModule.forRoot({
      commandMiddlewares: [UNIT_OF_WORK_MIDDLEWARE],
      queryMiddlewares: [ENTITY_MANAGER_MIDDLEWARE],
      eventMiddlewares: [ENTITY_MANAGER_MIDDLEWARE],
    }),
  ],
})
export class AppModule {}
```

- `UNIT_OF_WORK_MIDDLEWARE` runs each command in a transaction with its own identity map. The injected `EntityManager` joins it, and it is flushed and committed when the handler succeeds.
- `ENTITY_MANAGER_MIDDLEWARE` gives each query and event its own `EntityManager`, also outside an HTTP request. Without it, MikroORM rejects the global one there.
- `UNIT_OF_WORK` is the `IUnitOfWork`, a `MikroOrmUnitOfWork`, for work outside a command.

A `run` inside another joins it through a savepoint: an inner failure discards only its own changes, and an outer failure discards everything. Objects loaded outside the inner run are other instances than the ones it loads, so change in it only what it loads itself. Await it before you write anything else in the outer run: a failure also discards what the outer run writes meanwhile. The same goes for a nested `em.transactional`. Unlike the in-memory unit of work of ddd-kit, a second nested `run` while the first runs is rejected: await each one. A nested run that ends after the outer work has settled is discarded and rejects; the outer run waits for it before it commits, so it must not wait for the outer one to end.

A statement that fails, such as an insert with a repeated key, aborts the whole PostgreSQL transaction, even when the handler catches the error: the command is then rejected and nothing is stored. To go on after such a failure, put that statement in a nested `run`.

`afterCommit(action)` of `MikroOrmUnitOfWork` runs an action once the outermost `run` has committed, outside its transaction, one by one and in order. The actions of a failed run are dropped. A failing action undoes nothing and does not stop the next ones; `run` then rejects with its error, or with an `AggregateError`. A `run` called inside your own `em.transactional` joins it, and its actions run before that transaction commits. There too, a second `run` while the first runs is rejected, and so is a second `save`, `delete` or `append` at the same time: await each one.

To make [readiness](#health) fail without the database, turn on its indicator, which runs `select 1`. It is off by default, because an application that has its own `database` indicator would not start with two:

```ts
MikroOrmPersistenceModule.forRoot({ health: true }); // called "database"
MikroOrmPersistenceModule.forRoot({ health: { name: 'orders-db' } });
```

For another database, provide `MikroOrmHealthIndicator` over its `MikroORM`, with its own name:

```ts
@Module({
  providers: [
    {
      provide: 'AUDIT_HEALTH',
      useFactory: (orm: MikroORM) => new MikroOrmHealthIndicator(orm, 'audit-db'),
      inject: [getMikroORMToken('audit')],
    },
  ],
})
export class AuditModule {}
```

### Migrations

`runMigrations(options)` applies the pending migrations of the application and closes the connection. Install `@mikro-orm/migrations`, which only an application that calls it needs, and share the options with the application and the MikroORM CLI:

```ts
// mikro-orm.options.ts
import { EntityNamingStrategy } from '@jsisques/nestjs-kit/mikro-orm';
import { Migrator } from '@mikro-orm/migrations';
import { defineConfig } from '@mikro-orm/postgresql';

export const mikroOrmOptions = (clientUrl: string) =>
  defineConfig({
    clientUrl,
    entities,
    extensions: [Migrator],
    namingStrategy: EntityNamingStrategy,
    migrations: { path: 'dist/migrations', pathTs: 'src/migrations', tableName: 'api_migrations' },
  });
```

```ts
// migrate.ts
import { runMigrations } from '@jsisques/nestjs-kit/mikro-orm';

void runMigrations(mikroOrmOptions(databaseUrl));
```

Run `node dist/migrate.js` once in each deployment, before the new version starts, and not when the application starts:

- Several instances that start at once would apply the same migration at the same time: MikroORM does not lock its history.
- If a migration fails or the database does not answer, `runMigrations` rejects and the process exits with an error. The deployment stops there, and the old version keeps running. It waits 5 seconds for a connection: change it with `connectionTimeoutMillis` in `driverOptions`.
- The application does not need permission to change the tables.

The old version runs on the new tables until the new one replaces it, so a migration must not break it. A migration that waits for a lock does not fail, and blocks the queries that come after it: set `driverOptions: { lock_timeout: 5000 }` in the options of `migrate.ts` to make it reject instead.

Applications that share a database each need their own history, in `tableName`, and can then migrate in any order. Give each one its own `snapshotName` too, and set `snapshotOnMigrate: false`: otherwise MikroORM writes the tables of the others in the snapshot after a migration, and the next `migration:create` drops them. Create the first migration of each application with `migration:create --initial`: without a snapshot yet, a plain one compares with the whole database and drops the tables of the others.

`EntityNamingStrategy` takes the table from the name of the entity without its `Entity` suffix, so `OrderLineEntity` gives `order_line`. A written `tableName` wins, as in the entities of the kit. The suffix also goes from the names that MikroORM derives from the entity: the table and the columns of a many-to-many relation, and the default discriminator values of an inheritance. The other columns are named as with `UnderscoreNamingStrategy`. In an application that already has tables, all those names change, so review the next migration.

### Repositories

Extend `MikroOrmWriteRepository` for each aggregate. The mapper is the `IPersistenceMapper` of ddd-kit, and its model is a plain object: collections are arrays, and references are ids.

```ts
interface OrderModel { id: string; code: string; version: number; lines: { id: string; product: string }[] }

@Injectable()
export class OrderRepository extends MikroOrmWriteRepository<OrderId, Order, OrderModel> {
  constructor(em: EntityManager, @Inject(UNIT_OF_WORK) unitOfWork: MikroOrmUnitOfWork, @Inject(EVENT_BUS) eventBus: IEventBus) {
    super({ em, unitOfWork, eventBus, entity: OrderEntity, mapper: new OrderMapper(), populate: ['lines'] });
  }
}
```

- The entity has a single primary key, which stores the id as its primitives, and a `version` declared as a plain integer (`p.integer()`), not with the `version()` of MikroORM.
- `populate` names the relations that are part of the aggregate, such as its lines. They are loaded and stored with it. To delete the ones that the aggregate no longer has, declare `orphanRemoval` in the relation.
- `save` and `delete` reject with `VersionConflictException` an aggregate that someone else changed since it was loaded. Load it again and retry, or give up.
- The recorded events are published in the `EventBus` after the commit. If the command fails, nothing is stored or published: discard the aggregates it saved.
- A property that the mapper leaves out keeps its stored value; `null` clears it. A value object stored as an embeddable is replaced whole.
- Outside a command, each `save` and `delete` has its own transaction.

The aggregate records its events with their class and their data, and ddd-kit fills in the envelope:

```ts
export class OrderPlaced extends DomainEvent<{ readonly product: string; readonly dueAt: Date }> {
  static readonly EVENT_NAME = 'ORDER_PLACED';
}

export class Order extends AggregateRoot<OrderId> {
  place(product: string, dueAt: Date): void {
    this.record(OrderPlaced, { product, dueAt });
  }
}
```

Extend `MikroOrmReadRepository` for each view, and give it the function that builds the view from the row:

```ts
@Injectable()
export class OrderViews extends MikroOrmReadRepository<string, OrderRow, OrderView> {
  constructor(em: EntityManager) {
    super({ em, entity: OrderEntity, toView: ({ id, code }) => ({ id, code }) });
  }
}
```

`findByCriteria` takes the `Criteria` of `@QueryCriteria`. Its fields are the properties of the entity, dotted for the ones inside a relation, embeddable or JSON property (`origin.country`). A `neq` also finds nulls, `contains` is case-sensitive, nulls sort last, and the primary key breaks ties, so pages do not overlap. Strings sort by the collation of the database, and so does everything inside a JSON property, numbers included: give a number that you sort by its own column.

Each value must have the type of its column, or PostgreSQL may reject the query: declare each field [by its type](#filters-and-pagination). `contains` is for text columns, so declare a `uuid` column as `{ type: 'string', operators: ['eq', 'in'] }`. That does not check the text: PostgreSQL rejects one that is not a `uuid`.

### Outbox and inbox

The outbox stores integration events in the same transaction as the data. The inbox makes a repeated message run once. Add their entities to MikroORM, so your migrations create the `outbox_messages` and `inbox_messages` tables:

```ts
import { InboxMessageEntity, OutboxMessageEntity } from '@jsisques/nestjs-kit/mikro-orm';

MikroOrmModule.forRoot({ driver: PostgreSqlDriver, clientUrl, entities: [...entities, OutboxMessageEntity, InboxMessageEntity] });
```

An application that uses neither registers neither. Both use the schema that MikroORM is configured with, or else the `search_path` of the connection.

A change in the tables of the kit is released as a breaking change, with the SQL that it needs in the release notes.

Append inside the command, after you save the aggregate:

```ts
@CommandHandler(PlaceOrder)
export class PlaceOrderHandler implements ICommandHandler<PlaceOrder> {
  constructor(
    private readonly orders: OrderRepository,
    @Inject(OUTBOX) private readonly outbox: IOutbox,
  ) {}

  readonly execute = async (command: PlaceOrder) => {
    const order = Order.place(command.id);
    await this.orders.save(order);
    await this.outbox.append(
      generateIntegrationEvent({ name: 'order.placed', occurredAt: new Date(), payload: { orderId: command.id } }),
    );
  };
}
```

The event is committed or discarded with the data. Outside a `run`, `append` throws `UnitOfWorkNotActiveException`. Domain event handlers run after the commit, so append in the command and not in them.

Entries are delivered in the order in which they were appended, not committed. `save` locks the row of the aggregate, so appending after it keeps the order within one aggregate, as long as one relay runs at a time: parallel ones may deliver two events of an aggregate in any order.

[`/messaging`](#messaging) delivers the entries while the application runs. Without it, run the `OutboxRelay` of ddd-kit with your own publisher and a dead letter queue, and call `relay()` when you want to deliver:

```ts
const relay = new OutboxRelay(outbox, publisher, deadLetters);
await relay.relay();
```

Call it outside a command and a `run`: if that run failed, the entries already sent would stay pending.

Delivery is at least once. Parallel relays never claim the same entry at the same time. A sent or discarded entry is deleted.

To handle a message exactly once, claim, handle and complete it inside one `run`:

```ts
await unitOfWork.run(async () => {
  const claim = await inbox.claim(event.eventId);
  if (claim.status === 'processed') return;
  if (claim.status === 'in-progress') throw new MessageInProgressException(`Event ${event.eventId}`);
  await handle(event);
  await inbox.complete(event.eventId, claim.token);
});
```

A duplicate waits for the first run to end. If that run fails or the process dies, the claim is discarded with the data. This covers what the handler writes in the transaction. It does not cover other effects, such as an HTTP call. Let the errors of the handler leave the `run`: if you catch one, as `MessageConsumerPipeline` does when it moves a message to the dead letter queue, what the handler wrote before it is committed.

`DuplicateDropEventBusMiddleware` of ddd-kit does the same steps: call its `handle` inside the `run`. When a database error aborts the transaction, its release fails too and goes to `onReleaseError`. The rollback frees the message anyway.

Outside a `run`, each operation commits on its own. A duplicate gets `in-progress` while the claim lasts. The claim of a process that died expires after `inboxLeaseMs`. The handler may then run again, so it must tolerate that.

```ts
MikroOrmPersistenceModule.forRoot({ inboxLeaseMs: 60_000 });
```

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `inboxLeaseMs` | `300000` (5 minutes) | How long a claim that nothing completes or releases keeps others out |
| `events` | none | How the [event store](#event-store) builds each event again, by its `EVENT_NAME` |

Events and inbox values are stored as JSON, so use only what JSON can hold. `occurredAt` comes back as a `Date`. A date inside a payload comes back as a string.

The inbox grows with every message until you delete the old ones. `prune` deletes the messages processed before a date and returns how many; it never touches a claim in progress. The kit does not schedule it, so call it from your own job:

```ts
const days = 24 * 60 * 60 * 1000;
await inbox.prune(new Date(Date.now() - 30 * days));
```

A deleted message runs again if it arrives, so keep them for longer than your broker can redeliver one, or than a client can repeat an idempotency key if you store those too.

### Event store

It is the `IEventStore` of ddd-kit, which keeps event-sourced aggregates as streams of events. Add its entity to MikroORM:

```ts
import { StoredEventEntity } from '@jsisques/nestjs-kit/mikro-orm';

MikroOrmModule.forRoot({ driver: PostgreSqlDriver, clientUrl, entities: [...entities, StoredEventEntity] });
```

Then create the `stored_events` table with a [migration](#migrations) of your application, with `@mikro-orm/migrations` and `@mikro-orm/cli` installed and configured:

```sh
npx mikro-orm migration:create
```

The table uses the same schema as the outbox and the inbox. An application without an event store does not register the entity.

Events are stored as JSON, so declare how to build each one again, by its `EVENT_NAME`:

```ts
MikroOrmPersistenceModule.forRoot({
  events: {
    ORDER_PLACED: (stored) => {
      const { product, dueAt } = stored.data as { product: string; dueAt: string };
      return new OrderPlaced(stored, { product, dueAt: new Date(dueAt) });
    },
  },
});
```

`stored` has the envelope of the event, with `occurredAt` as a `Date`, and its `data` as JSON gives it back. Give `stored` to the constructor, so that the event keeps the `eventId`, the `occurredAt` and the version with which it was stored. An event that is not declared is rejected by `append`, and also when it is read: keep declaring every event that is stored. When the fields of an event change, read its `schemaVersion` there.

The events stored with ddd-kit 0.9 or earlier have no `data`: their fields are next to the envelope. If you have some, read both shapes:

```ts
const { product, dueAt } = (stored.data ?? stored) as { product: string; dueAt: string };
```

Inject it with `EVENT_STORE`, and give it to the `EventSourcedRepository` of ddd-kit. Its aggregates extend `EventSourcedAggregateRoot` and call `apply(OrderPlaced, data)` instead of `record`:

```ts
@Injectable()
export class OrderRepository extends EventSourcedRepository<OrderId, Order> {
  constructor(@Inject(EVENT_STORE) eventStore: IEventStore) {
    super({ aggregateType: 'Order', eventStore, create: (id) => new Order(id) });
  }
}
```

- `append` joins the running command or `run`, and is committed or discarded with it. Inside your own `em.transactional`, it joins that transaction. Outside all of them, it commits on its own.
- When two appends expect the same version of a stream, one is stored and the other rejects with `VersionConflictException`. The command can catch it and go on. This needs the default isolation level of PostgreSQL, `read committed`: with a stricter one, the other append rejects with an error of the database and aborts its transaction.
- `readAll(position)` gives the events of every stream after that position. A reader that resumes from the last position it saw never skips an event. Positions can have gaps.
- Appends run one at a time in the whole table: each one waits for the commands that have already appended. Keep those commands short, and append after their other writes. Two commands that append and change the same row in opposite orders can deadlock, and PostgreSQL rejects one.
- Inside a `run`, `read` and `readAll` also give what that run has appended and not yet committed. Move the checkpoint of a projection in that same `run`, or read outside it.
- Write to the table only through the event store.

It has no snapshots, and it does not run projections.

### Dead letters

`DEAD_LETTER_QUEUE` is the `IDeadLetterQueue` of ddd-kit, which keeps the events that were given up. Add `DeadLetterMessageEntity` to the `entities`, and create a migration for its table, `dead_letter_messages`.

```ts
const [entry] = await deadLetters.readAll();
await consumer.deliver(entry.event);
await deadLetters.remove(entry.id);
```

`readAll` returns the entries in the order in which they were recorded. Each one has the `event`, the `attempts`, the time in `recordedAt` and the `lastError` as plain data: the name, message, stack, code and cause of an `Error`. Deliver the event again to replay it, then remove the entry, in that order: a failure between the two handles the event twice instead of losing it. `remove` ignores an unknown id.

## `/typeorm`

It implements the unit of work, the repositories, the outbox, the inbox, the event store and the dead letter queue of ddd-kit with [TypeORM](https://typeorm.io) 1 on PostgreSQL. The application installs `typeorm`, `pg` and `@nestjs/typeorm`, and configures the default `DataSource` itself.

```ts
import { TypeOrmModule } from '@nestjs/typeorm';
import { CqrsModule } from '@jsisques/nestjs-kit/cqrs';
import { TypeOrmPersistenceModule, UNIT_OF_WORK_MIDDLEWARE } from '@jsisques/nestjs-kit/typeorm';

@Module({
  imports: [
    ContextModule,
    TypeOrmModule.forRoot({ type: 'postgres', url, entities }),
    TypeOrmPersistenceModule.forRoot(),
    CqrsModule.forRoot({ commandMiddlewares: [UNIT_OF_WORK_MIDDLEWARE] }),
  ],
})
export class AppModule {}
```

`UNIT_OF_WORK_MIDDLEWARE` runs each command in a transaction. `UNIT_OF_WORK` is the `IUnitOfWork`, a `TypeOrmUnitOfWork`, for work outside a command and to reach that transaction.

**Write through `unitOfWork.manager`.** TypeORM does not know which transaction the caller is in, so a `Repository` or `EntityManager` that you inject from `@nestjs/typeorm` does not join it: what it writes is committed on its own, even when the command fails.

```ts
@CommandHandler(RenameItem)
export class RenameItemHandler implements ICommandHandler<RenameItem> {
  constructor(@Inject(UNIT_OF_WORK) private readonly unitOfWork: TypeOrmUnitOfWork) {}

  readonly execute = async ({ id, name }: RenameItem) => {
    await this.unitOfWork.manager.getRepository(ItemEntity).update({ id }, { name });
  };
}
```

`manager` is that of the running transaction, or that of the `DataSource` outside a command and a `run`. Read it each time instead of keeping it: it stops working when its transaction ends. Code that outlives its run, such as a promise that nobody awaits, gets `UnitOfWorkNotActiveException`; to write there, open a `run`.

**Await every write before the handler ends.** TypeORM sends the writes still pending after the rollback, where each one commits on its own. `Promise.all` leaves them pending when another of its promises fails: await one write after another.

A `run` inside another joins it through a savepoint: an inner failure discards only its own changes, and an outer failure discards everything. Await it before you write anything else in the outer run: a failure also discards what the outer run writes meanwhile, and if one of those writes fails, later ones may commit on their own. A second nested `run` while the first runs is rejected. A nested run that ends after the outer work has settled is discarded and rejects; the outer run waits for it before it commits, so it must not wait for the outer one to end.

Use `run`, not `manager.transaction` or `dataSource.transaction`: the unit of work does not see those.

A statement that fails, such as an insert with a repeated key, aborts the whole PostgreSQL transaction, even when the handler catches the error: the command is then rejected and nothing is stored. To go on after such a failure, put that statement in a nested `run`.

`afterCommit(action)` runs an action once the outermost `run` has committed, outside its transaction, one by one and in order. The actions of a failed run are dropped. A failing action undoes nothing and does not stop the next ones; `run` then rejects with its error, or with an `AggregateError`.

To make [readiness](#health) fail without the database, turn on its indicator, as [in `/mikro-orm`](#mikro-orm):

```ts
TypeOrmPersistenceModule.forRoot({ health: true }); // or { health: { name: 'orders-db' } }
```

For another database, provide `new TypeOrmHealthIndicator(dataSource, 'audit-db')` with a factory that injects `getDataSourceToken('audit')`.

### Repositories

`TypeOrmWriteRepository` and `TypeOrmReadRepository` work as [those of `/mikro-orm`](#repositories), with these options:

```ts
@Injectable()
export class OrderRepository extends TypeOrmWriteRepository<OrderId, Order, OrderModel> {
  constructor(@Inject(UNIT_OF_WORK) unitOfWork: TypeOrmUnitOfWork, @Inject(EVENT_BUS) eventBus: IEventBus) {
    super({ unitOfWork, eventBus, entity: OrderEntity, mapper: new OrderMapper(), relations: ['lines'] });
  }
}

@Injectable()
export class OrderViews extends TypeOrmReadRepository<string, OrderRow, OrderView> {
  constructor(@Inject(UNIT_OF_WORK) unitOfWork: TypeOrmUnitOfWork) {
    super({ unitOfWork, entity: OrderEntity, toView: ({ id, code }) => ({ id, code }) });
  }
}
```

- The entity has a single primary key, which stores the id as its primitives, and a `version` declared as a plain integer column, not with `@VersionColumn`.
- `relations` names the relations that are part of the aggregate. Name the nested ones too: `['lines', 'lines.parts']`. The repository stores them and removes the ones that the aggregate no longer has, whatever their `cascade` and `orphanedRowAction` say. It rejects a model with children of a relation that is not named. Children are those whose table has the foreign key; any other relation named here is loaded, and only the reference to it is stored.
- A child cannot go from one relation to another of the same parent in one `save`: save without it, and then with it.
- The id of a child must be unique among all aggregates: `save` rejects one that is stored under another. To move it, save first the aggregate that loses it.
- Give each id as TypeORM reads it: a string for a `bigint`, and lowercase for a `uuid`.
- A property that the mapper leaves out keeps its stored value; `null` clears it. An embedded object is replaced whole. One with every column null is read as an object of nulls, not as `null`.
- Children are loaded in no particular order.

The fields of a `Criteria` are the properties of the entity, dotted for the ones inside a relation, embedded or JSON property; an unknown one throws a `TypeError`. Inside a JSON property, numbers filter and sort as numbers. Everything else is as in `/mikro-orm`.

### Outbox, inbox and dead letters

`OUTBOX`, `INBOX` and `DEAD_LETTER_QUEUE` work as in `/mikro-orm`: see [outbox and inbox](#outbox-and-inbox) and [dead letters](#dead-letters). The tables are the same. Add the entities that you use to the `DataSource`:

```ts
import {
  DeadLetterMessageEntity,
  InboxMessageEntity,
  OutboxMessageEntity,
} from '@jsisques/nestjs-kit/typeorm';

TypeOrmModule.forRoot({
  type: 'postgres',
  url,
  entities: [...entities, OutboxMessageEntity, InboxMessageEntity, DeadLetterMessageEntity],
});
```

Then create their tables with a migration of your application. The CLI needs a file that exports a `DataSource` with those same entities and with `migrations: ['dist/migrations/*.js']`: without that option, `migration:run` ends well and creates nothing. Build before each command, because it reads the compiled files:

```sh
npx typeorm migration:generate src/migrations/messaging -d dist/data-source.js
npm run build
npx typeorm migration:run -d dist/data-source.js
```

```ts
TypeOrmPersistenceModule.forRoot({ inboxLeaseMs: 60_000 });
```

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `inboxLeaseMs` | `300000` (5 minutes) | How long a claim that nothing completes or releases keeps others out |
| `events` | none | How the [event store](#event-store-1) builds each event again, by its `EVENT_NAME` |

What differs from `/mikro-orm`:

- The outbox, the inbox and the dead letter queue join only a `run` of the unit of work, not your own `dataSource.transaction`. Like `manager`, they throw `UnitOfWorkNotActiveException` in code that outlived its run: start workers, timers and relays when the application starts, not inside a command.
- The tables are in the `schema` of the entity or of the `DataSource`, or else in the `search_path` of the connection.
- The entities name their columns. A naming strategy that renames a column even when it has a name, unlike the usual ones, creates tables that the kit cannot use.

### Event store

`EVENT_STORE` works [as in `/mikro-orm`](#event-store), and is a `TypeOrmEventStore`. Add `StoredEventEntity` of `@jsisques/nestjs-kit/typeorm` to the `entities` of the `DataSource`, create its table, `stored_events`, with a migration, and declare the events in `events` of `TypeOrmPersistenceModule.forRoot`.

What differs from `/mikro-orm`, besides the points above:

- `append` in your own `dataSource.transaction` does not join it, and commits on its own.
- In code that outlived its run, `read` and `readAll` throw, but `append` still commits on its own.

A change in the tables of the kit is released as a breaking change, with the SQL that it needs in the release notes.

## `/messaging`

It sends the outbox to other applications and handles their events. It runs the `OutboxRelay` and the `MessageConsumerPipeline` of ddd-kit while the application runs. `backend` chooses what carries the events, and the handlers do not know it. The kit loads the libraries of the chosen one only, so the application installs just those:

| `backend.type` | What it is | It needs |
|---|---|---|
| `redis` | [BullMQ](https://bullmq.io) on Redis | `bullmq` and `ioredis` |

The applications that share a queue choose the same one.

```ts
import { MessagingModule } from '@jsisques/nestjs-kit/messaging';

@Module({
  imports: [
    MikroOrmModule.forRoot({ driver: PostgreSqlDriver, clientUrl, entities }),
    MikroOrmPersistenceModule.forRoot(),
    MessagingModule.forRoot({
      backend: { type: 'redis', url: 'redis://localhost:6379' },
      relay: { queues: ['billing', 'shipping'] },
      consumer: { queue: 'orders' },
    }),
  ],
})
export class AppModule {}
```

Call `app.enableShutdownHooks()`, so the module closes when the process is told to stop.

It needs `OUTBOX`, `INBOX` and `DEAD_LETTER_QUEUE` from a global module, such as `MikroOrmPersistenceModule` with its [three entities](#outbox-and-inbox) or `TypeOrmPersistenceModule` with [its own](#outbox-inbox-and-dead-letters). Another adapter of those ports of ddd-kit works too.

A process may send, handle, both or neither. Each subscriber has one queue of its own and its own inbox. Every event goes to every queue of `relay.queues`, so **adding a subscriber means adding its queue to the publisher**. A subscriber skips the events that it has no handler for.

### Handlers

```ts
const orderPlaced = { name: 'order.placed', version: 1, payload: z.object({ orderId: z.string() }) };

@IntegrationEventHandler(orderPlaced)
export class ShipOrder implements IIntegrationEventHandler<{ orderId: string }> {
  constructor(@Inject(COMMAND_BUS) private readonly commands: ICommandBus) {}

  async handle(event: IntegrationEvent<{ orderId: string }>): Promise<void> {
    await this.commands.dispatch(new CreateShipment(event.payload.orderId));
  }
}
```

A handler is a singleton provider of the application. Its contracts hold any synchronous Standard Schema, and the payload it gets is the output of the schema. One event name has one handler: a second one stops the start. For two versions of an event, give both contracts to the same handler. `currentExecutionContext()` of ddd-kit has the correlation id and the tenant of the event.

### What is guaranteed

- **Delivery is at least once.** The inbox drops a repeated event, but the claim and its completion are outside the transaction of the handler. If the process dies between the commit of the handler and the completion, the handler runs again once the claim expires. Do the work in a command, so `UNIT_OF_WORK_MIDDLEWARE` makes it atomic, and make it safe to repeat.
- **Order is not guaranteed.**
- **A handler that keeps failing makes a [dead letter](#dead-letters)**, after `consumer.retry`. So does a payload that does not match its contract, or a version without one. To replay it, call `deliver` of `MESSAGE_CONSUMER` and then `remove`, in an application that has the handler: elsewhere `deliver` rejects, so the event is not lost:

```ts
await consumer.deliver(entry.event);
await deadLetters.remove(entry.id);
```

- **When the event cannot be processed or dead lettered**, such as with the database down, BullMQ delivers it again every 5 seconds.
- **Some jobs stay among the failed ones of BullMQ:** one whose envelope is broken, and one whose worker dies with it more than once (`maxStalledCount`). The kit does not delete them.

### When Redis is down

The application starts, and each queue and worker logs `Redis error` once per outage. The entries stay pending in the outbox and are sent when Redis is back. `app.close()` waits for the running handlers, not for Redis. That includes the retries of `consumer.retry`, so keep them shorter than the time your platform gives the process to stop. A Redis that keeps the connection open and does not answer can still hold the close: nothing limits that wait.

Set `maxmemory-policy` of Redis to `noeviction`: with another one Redis may delete jobs.

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `backend` | Required | `type: 'redis'` with the `RedisOptions` of BullMQ, such as `host`, `port`, `password`, `tls` or `url`. A client instance is rejected, so there is no Redis Cluster |
| `relay.queues` | No relay | One queue for each subscriber |
| `relay.intervalMs` | `1000` | The wait between two passes of the relay |
| `consumer.queue` | No consumer | The queue of this application |
| `consumer.concurrency` | `1` | Events handled at the same time |
| `consumer.retry` | 3 attempts, 100 ms to 10 s | The `IRetryPolicyOptions` of ddd-kit, before an event becomes a dead letter |

`backend` replaces `connection`, which is not accepted any more. Add the type to the same options; the queues and their jobs do not change:

```diff
- MessagingModule.forRoot({ connection: { host, port }, relay, consumer })
+ MessagingModule.forRoot({ backend: { type: 'redis', host, port }, relay, consumer })
```

## `/jobs`

It runs background jobs, on request or on a schedule, and asks other applications for theirs. `backend` chooses what runs them, and the handlers and the callers do not know it. The kit loads the libraries of the chosen one only, so the application installs just those:

| `backend.type` | What it is | It needs |
|---|---|---|
| `redis` | [BullMQ](https://bullmq.io) on Redis | `bullmq` and `ioredis` |
| `postgres` | BullMQ on [PostgreSQL](#jobs-on-postgresql) | `bullmq` and `pg` |

- **Choose `postgres`** when the application already has PostgreSQL and its jobs are reports, emails or nightly tasks: there is no other service to run, protect and watch.
- **Choose `redis`** when you already have it, or when there are many jobs: each one is several writes, which in PostgreSQL share the disk and the connections with your data.
- With another technology, give `backend` [one of your own](#a-backend-of-your-own).

```ts
import { JobsModule } from '@jsisques/nestjs-kit/jobs';

@Module({
  imports: [
    JobsModule.forRoot({
      backend: { type: 'redis', url: 'redis://localhost:6379' },
      prefix: 'worker', // the namespace of the queues of this application
    }),
  ],
})
export class AppModule {}
```

Call `app.enableShutdownHooks()`, so the module closes when the process is told to stop. `forRootAsync({ imports, inject, useFactory })` takes the options from a factory. An application may run jobs, enqueue them, both or neither.

### A job or an integration event

| | Job | [Integration event](#messaging) |
|---|---|---|
| What it is | An order: "build this report" | A fact: "the order was placed" |
| Who gets it | One worker | Every subscriber |
| When the backend is down | The caller gets an error, and decides | It waits in the outbox, and is sent later |

**A command that saves data must not publish a job too**: one of the two could fail alone. Publish an integration event, whose outbox shares the transaction of the data.

### Run jobs

The application that asks for a job and the one that runs it share its contract:

```ts
export const noteReport = {
  prefix: 'worker', // only if another application publishes it
  queue: 'note-report',
  name: 'note-report',
  data: z.object({ noteId: z.string() }),
};
```

```ts
import { QueueJob } from '@jsisques/nestjs-kit/jobs';

@QueueJob({ queue: noteReport.queue, schema: noteReport.data })
export class NoteReportJob implements IJobHandler<{ noteId: string }> {
  constructor(@Inject(COMMAND_BUS) private readonly commands: ICommandBus) {}

  async run({ id, data }: IJobRun<{ noteId: string }>): Promise<void> {
    await this.commands.dispatch(new CreateNoteReport(id, data.noteId));
  }
}
```

List it in the `providers` of any module. `IJobHandler` and `IJobRun` come from `@jsisques/ddd-kit/application`. A handler is a singleton, and a second one for the same queue stops the start.

- **A job may run more than once**, so what it writes must be safe to repeat. `id` is a UUID, the same in every delivery and every retry: use it as the id of the row. It is the id of the job when that is a UUID, and otherwise one calculated from the queue and that id.
- **A job that fails is retried** up to 3 times in all, after 1 and 2 seconds, and then stays among the failed ones of BullMQ.
- **`schema`** is any Standard Schema, and `data` is its output. Data that does not match fails the job without retries, and so does a handler that throws the `InvalidJobDataException` of ddd-kit. Without a schema, `data` is not checked.
- The failed job in BullMQ names the fields that do not match, without their values.
- **Each run has its own context**, with `id` as its correlation id, and logs `Job completed` or `Job failed` with the queue, the id, the attempt and the duration. A job whose process died is logged as `Job stalled` by the replica that finds it, and runs again.
- **With [`/tracing`](#tracing)**, each run has a span with the name of its queue, in the trace of who published the job.

| Option of `@QueueJob` | Default | What it does |
|---|---|---|
| `queue` | Required | The queue, without `:` |
| `schema` | None | Checks the data |
| `concurrency` | `1` | Jobs that each replica runs at once. With `schedule`, always one in all the replicas |
| `schedule` | None | [Runs it on a schedule](#schedules) |

### Schedules

```ts
@QueueJob({ queue: 'report-build', schedule: { pattern: '0 6 * * *', tz: 'Europe/Madrid' } })
export class ReportBuildJob implements IJobHandler {
  async run({ id }: IJobRun): Promise<void> {}
}
```

`pattern` is a cron pattern, with an optional first field for the seconds. One that is not valid stops the start. Without `tz` it follows the time zone of the process.

With several replicas, each run is enqueued once, and a run never overlaps with the next one: a run that is due while another one is active waits for it. A run that was due while no replica was running is skipped: the next one is the following in the pattern.

The schedule stays in the backend, and is stored when the application starts: if the backend loses its data, restart the application. If you delete it from the code, remove it from there too, with `removeJobScheduler(queue)` and `removeGlobalConcurrency()` of a `Queue` of BullMQ.

### Publish jobs

```ts
import { JOB_PUBLISHER } from '@jsisques/nestjs-kit/jobs';

@Injectable()
export class NoteReports {
  constructor(@Inject(JOB_PUBLISHER) private readonly jobs: IJobPublisher) {}

  async request(noteId: string): Promise<string> {
    const id = generateUuidV7();
    await this.jobs.publish(noteReport, { id, data: { noteId } });
    return id;
  }
}
```

- `prefix` of the contract is that of the application that runs the job. Without it, the job is for this application.
- `id` is a UUID. While the queue keeps a job with that id, another one is not added.
- **It never waits for the backend to be back.** Without a connection it fails at once, and with a server that does not answer, after 2 seconds. It throws the `JobNotPublishedException` of ddd-kit, which `HttpErrorsModule` answers as 503. The job may have arrived anyway, so try again with the same `id`.
- The application starts with the backend down, and publishes again when it is back. Until the first connection opens, right after the start, it fails too.
- To change the retries of one job, inject it as `IQueueJobPublisher` and pass them last: `publish(noteReport, job, { attempts: 5 })`.

In tests, replace `JOB_PUBLISHER` with the `InMemoryJobPublisher` of ddd-kit.

### Health and shutdown

The application listens without waiting for the backend, and the jobs start when it is ready. To make [readiness](#health) fail without the backend, add the indicator, called `jobs`. An application that only publishes does not want it, because the rest of it works without the backend:

```ts
import { JobsHealthIndicator } from '@jsisques/nestjs-kit/jobs';

@Module({ providers: [JobsHealthIndicator] })
export class WorkerModule {}
```

`app.close()` takes no more jobs and waits for the running ones, without a limit: keep them shorter than the time your platform gives the process to stop. Then it waits for the backend up to `shutdownTimeoutMs`, and hardly at all without a connection. A job whose end the backend did not hear is delivered again.

### A schedule that stopped running

A worker can be healthy while its daily report has not been built for three days, because every run fails or one never ends. With `maxSilenceMs`, readiness watches it:

```ts
@QueueJob({
  queue: 'report-build',
  schedule: { pattern: '0 6 * * *', maxSilenceMs: 25 * 60 * 60 * 1_000 },
})
```

- An indicator called `schedules` fails when the last run that finished well is older than that. The log entry `Health check failed` names the queue and the date of that run.
- `maxSilenceMs` has to be longer than the interval plus what a run takes.
- The date is in the backend, so every replica gives the same answer and a restart does not lose it. A schedule that has never finished well counts from the first time that it was stored.
- The indicator also fails without a connection to the backend, because it cannot read the date.
- **It is part of readiness**, which decides on traffic and on deployments: a failing task takes the instance out of service and can stop a deployment, also the one that fixes it. Leave it out of a schedule for which that is worse than the silence. Liveness never includes it, because a restart does not fix a task that fails.

### Jobs on Redis

Set `maxmemory-policy` of Redis to `noeviction`: with another one Redis may delete jobs.

`backend` takes the `RedisOptions` of BullMQ, such as `url`, `host`, `port`, `password` or `tls`. A client instance is rejected, so there is no Redis Cluster.

### Jobs on PostgreSQL

```ts
JobsModule.forRoot({
  backend: { type: 'postgres', url: 'postgres://localhost:5432/app' },
  prefix: 'worker', // the schema of the queues
});
```

It takes `url`, or `host`, `port`, `user`, `password` and `database`, and also `ssl` and `max`, the connections of each pool. It does not take a pool of the application. PostgreSQL 13 is the minimum, and BullMQ recommends 14 or later.

**Run the migrations in your deployment**, before the application starts. The module does not run them, so its user needs no permission to change the schema. This creates the schema and its tables, and does nothing when they are up to date:

```ts
import { runMigrations } from 'bullmq';
import pg from 'pg';

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await runMigrations(client, 'worker'); // the prefix
await client.end();
```

Run them again when you update `bullmq`. Without them the application starts, but its jobs do not, and the log says so. They begin on their own once the migrations have run.

- **Several applications share a database** with a `prefix` each, which is a schema: letters, digits, `_` and `$`, without starting with a digit, and 63 characters at most. To publish to another application, the user of the database needs `USAGE` on its schema and on its sequences, and to read and write its tables.
- The data of a job is `jsonb`, which cannot have the character `\u0000`: publishing it always fails.
- An application that only publishes to others does not need a schema of its own. The log says once that it is missing.
- **Count the connections**, of all the replicas. Each job keeps one open, on which it waits for work, and has a pool that opens up to `max`, 10 by default. Without work that is about 3 for each job, and PostgreSQL has 100 by default: when they run out, some jobs do not run. With many jobs set `max: 1`, which leaves 2 for each. Publishing has another pool for each schema.
- **Connect to PostgreSQL directly**, or through a pooler in session mode. `LISTEN` and the schema of the connection do not work with one in transaction mode, such as PgBouncer has it.
- A job is not part of the transaction of your data, although it is the same database: see [a job or an integration event](#a-job-or-an-integration-event).

### A backend of your own

`backend` also takes an object that implements `IJobsBackend`, with any technology. The handlers, the callers, the ids, the schemas, the logs and the health stay the same:

```ts
import type { IJobsBackend, IJobsSettings, IRunnableJob } from '@jsisques/nestjs-kit/jobs';

export class MyBackend implements IJobsBackend {
  assertJob({ schedule }: IRunnableJob): void {
    if (schedule) throw new Error('this backend has no schedules'); // the application does not start
  }

  start(jobs: readonly IRunnableJob[], { prefix, retry }: IJobsSettings): void {
    // For each job, take the ones of its queue and call job.run({ id, name, data, attempt, traceContext })
  }

  // publish, check, scheduleDates, stop and close
}

JobsModule.forRoot({ backend: new MyBackend(), prefix: 'worker' });
```

The comments of `IJobsBackend` say what each method has to guarantee. The ones that the rest depends on:

- **One replica runs each job**, and the job of a process that died runs again.
- **A run of a schedule never overlaps with another one**, in any replica.
- **A run that rejects with `InvalidJobDataException` is not tried again.** Any other one is, as `retry` says.
- **`publish` does not hang**: it fails at once without a connection, and in a limited time without an answer.
- **`stop` waits for the running jobs**, and `close` waits for nothing.
- **What it cannot do stops the start**, in `assertJob`. It must not be ignored.

[A backend in memory](src/jobs/own-backend.spec.ts) is one of the tests of the kit.

### Options of `/jobs`

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `backend` | Required | What runs the jobs: `type: 'redis'` or `type: 'postgres'` with the options of its connection, or an `IJobsBackend` |
| `prefix` | Required | The namespace of the queues of this application: the first part of its keys in Redis, or its schema in PostgreSQL |
| `retry` | `{ attempts: 3, backoff: { type: 'exponential', delay: 1_000 } }` | The retries of the jobs that it schedules or publishes. `type` can be `fixed` |
| `keep` | `{ completed: 100, failed: 1_000 }` | The finished jobs that each queue keeps |
| `shutdownTimeoutMs` | `5_000` | How long the shutdown waits for the backend once the running jobs have finished |

## `/mcp`

It offers commands and queries of the application as tools of an [MCP](https://modelcontextprotocol.io) server, so an AI client can call them. It works on Express and Fastify. The application installs `@modelcontextprotocol/sdk@^1.32.3`.

```ts
import { AUTHENTICATOR, McpModule } from '@jsisques/nestjs-kit/mcp';

@Module({ providers: [{ provide: AUTHENTICATOR, useClass: JwtAuthenticator }] })
export class IdentityModule {}

@Module({
  imports: [
    ContextModule,
    CqrsModule.forRoot(),
    IdentityModule,
    OrdersModule,
    McpModule.forRoot({ server: { name: 'shop', version: '1.0.0' } }),
  ],
})
export class AppModule {}
```

Mark each tool with `@McpTool()` and list it in the `providers` of any module; it needs no `@Injectable()`. TypeScript rejects a class that does not implement `IMcpTool`.

```ts
@McpTool()
export class PlaceOrderTool implements IMcpTool<string> {
  readonly name = 'place-order';
  readonly description = 'Places an order';
  readonly inputSchema = { type: 'object' as const, properties: { sku: { type: 'string' } }, required: ['sku'] };

  // The client only sees inputSchema: nothing checks the input against it, so validate it here.
  async createMessage(input: unknown): Promise<PlaceOrder> {
    return new PlaceOrder((await validateInput(PlaceOrderSchema, input)).sku);
  }
}
```

The message goes through the buses of `CqrsModule`, and its result is sent as JSON; `serializeResult` changes that. A repeated name stops the start, and so does a tool class that is transient or request-scoped, directly or through a dependency. `validateInput` comes from `@jsisques/ddd-kit/transport`.

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `server` | required | Name and version that the clients see |
| `path` | `/mcp` | Path of the endpoint |
| `allowAnonymous` | `false` | Runs a request without credentials as anonymous |
| `allowedOrigins` | none | Origins of the web pages that may call it, such as `https://app.example` |

The endpoint is a controller: the global prefix, versioning, guards and body limit of the application apply to it.

### Transport

It speaks Streamable HTTP without sessions: each `POST` is answered with JSON on its own, so any instance can take it. The server cannot send notifications to the client, it ignores the ones that cancel a request, and `GET`, `DELETE`, `PUT` and `PATCH` answer 405.

The body of a `POST` is a single message. A JSON-RPC batch, which the 2025-06-18 version of the specification removed, answers 400 and runs no tool, also when it has one message.

A request with an `Origin` header, which browsers send, answers 403 unless `allowedOrigins` lists it. A web page also needs the CORS of NestJS.

### Authentication

Each request carries `Authorization: Bearer <token>`. The module gives the token to the `IAuthenticator` of ddd-kit that the application provides under `AUTHENTICATOR`, in any module. Handlers and tools read its `userId` and `tenantId` from `currentExecutionContext()`.

| Request | Answer |
|---|---|
| Without a token, or with one that the authenticator rejects with `UnauthenticatedException` or resolves without a `userId` | 401 with `WWW-Authenticate`; no tool runs |
| The authenticator fails for another reason | 500, or the status that `HttpErrorsModule` declares for its code |

The credential is called `mcp` in [`currentPrincipal()`](#who-runs-the-request). With [`/auth`](#auth), its guard leaves this endpoint alone, so the credentials of the web are not valid here. The kit does not publish OAuth metadata, so give the token to the client in its configuration.

Without an authenticator the application does not start, unless `allowAnonymous` says that anyone may call the tools. With both, a request without `Authorization` is anonymous and one that has it is authenticated. If a global guard of the application calls [`setPrincipal`](#user-and-tenant), the anonymous request runs as that user.

### Permissions

`@RequirePermissions` of [`/auth`](#auth) works on a tool, on its class or on `createMessage`. Prefer the class: a subclass that overrides `createMessage` loses the permissions of that method, and on any other method the decorator does nothing. The kit asks the `IAuthorizer` of ddd-kit, which the application provides under `AUTHORIZER` in any module, about each one. `AuthModule` is not needed.

```ts
import { AUTHORIZER, RequirePermissions } from '@jsisques/nestjs-kit/auth';

@Module({ providers: [{ provide: AUTHORIZER, useClass: RolesAuthorizer }] })
export class PermissionsModule {}

@RequirePermissions('orders.write')
@McpTool()
export class PlaceOrderTool implements IMcpTool<string> {}
```

| Call to a tool that asks for permissions | Answer |
|---|---|
| The user has all of them | The tool runs |
| The `IAuthorizer` denies one | A failure with `FORBIDDEN` and 403; the tool does not run |
| Anonymous, with `allowAnonymous` | A failure with `UNAUTHENTICATED` and 401; the tool does not run |
| The `IAuthorizer` fails | A failure with 500, or the status that `HttpErrorsModule` declares for its code; the tool does not run |

These are [failures](#failures) of the tool, so the HTTP status is 200. Without an `IAuthorizer` the application does not start if a tool asks for permissions. A tool that asks for none is open to whoever can use the endpoint, and `tools/list` shows every tool, also those that the user cannot call.

### Failures

A tool that fails answers a result with `isError` and the `code`, `status` and `message` of the exception. The statuses are those of `HttpErrorsModule`, or of ddd-kit without it. An exception without a declared status counts as 500: the message is then generic, and the error is logged as `MCP tool failed` through the `ILogger` under `LOGGER` (also exported by `/mcp`) or else the `ConsoleLogger` of ddd-kit.

## `/graphql`

It runs [`@nestjs/graphql`](https://docs.nestjs.com/graphql/quick-start) on [Apollo Server](https://www.apollographql.com/docs/apollo-server) 5, with criteria inputs, the errors of the kit and a limit on how much a query may ask for. It works on Express and Fastify.

```sh
npm install @nestjs/graphql @nestjs/apollo @apollo/server graphql graphql-query-complexity
npm install @as-integrations/express5 # on Express
npm install @as-integrations/fastify  # on Fastify
```

```ts
import { GraphqlModule } from '@jsisques/nestjs-kit/graphql';

@Module({
  imports: [ContextModule, CqrsModule.forRoot(), GraphqlModule.forRoot({ autoSchemaFile: true, maxComplexity: 500 }), OrdersModule],
})
export class AppModule {}
```

Use it instead of `GraphQLModule.forRoot`. Resolvers, types and guards are those of `@nestjs/graphql`. With [`/auth`](#in-graphql-resolvers), every query and mutation needs a credential unless it is `@Public()`.

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `maxComplexity` | required | The highest complexity of an operation; a finite number above 0 |
| `includeStacktraceInErrorResponses` | `false` | Sends the stack of each error to the client |
| `stopOnApplicationShutdown` | `true` | Stops Apollo right before the HTTP server closes. With `false` it stops in `onModuleDestroy`, and an open subscription of [`/trpc`](#subscriptions) delays the shutdown up to 10 seconds |
| Any other option of `ApolloDriverConfig` | that of `@nestjs/apollo` | Passed as it is, such as `autoSchemaFile`, `path`, `plugins` or `introspection` |

`driver`, `formatError` and `autoTransformHttpErrors` belong to the kit, and `subscriptions` and `installSubscriptionHandlers` are [not covered](#not-covered): with any of them, `forRoot` throws.

### Filters and pagination

`@CriteriaArg` adds a `criteria` argument to a query and gives the resolver the `Criteria`, already checked against the `FilterFieldRegistry`:

```ts
import { CriteriaArg } from '@jsisques/nestjs-kit/graphql';

const orderCriteria: IParseCriteriaOptions = {
  fields: new FilterFieldRegistry({ status: { type: 'string', operators: ['eq', 'in'] }, createdAt: 'date' }),
  defaultPageSize: 10,
  maxPageSize: 50,
};

@Resolver(() => Order)
export class OrdersResolver {
  constructor(@Inject(QUERY_BUS) private readonly queries: IQueryBus) {}

  @Query(() => [Order])
  orders(@CriteriaArg(orderCriteria) criteria: Criteria) {
    return this.queries.ask(new FindOrders(criteria));
  }
}
```

A client asks:

```graphql
query {
  orders(
    criteria: {
      filters: [{ field: "status", operator: in, value: ["open", "paid"] }, { field: "createdAt", operator: gte, value: "2026-01-01" }]
      sorts: [{ field: "createdAt", direction: desc }]
      pagination: { page: 2, pageSize: 20 }
    }
  ) {
    id
  }
}
```

The options are those of `parseCriteria`. The operators are those of ddd-kit, and `value` takes a string, number, boolean, `null` or, for `in`, a list. The type of a field converts the text of its values, as in the query string, and `fieldTypes` still works. `CriteriaInput`, `FilterInput`, `SortInput` and `PaginationInput` are exported for your own inputs. `defaultPageSize` and `maxPageSize` are required here too.

### Errors

Each error carries the `code` and `status` of the kit in its `extensions`:

```json
{
  "errors": [
    {
      "message": "The request is not valid: 1 problem",
      "locations": [{ "line": 1, "column": 3 }],
      "path": ["orders"],
      "extensions": {
        "code": "INVALID_REQUEST",
        "status": 400,
        "errors": [{ "parameter": "pagination.pageSize", "detail": "must be at most 50", "code": "PAGE_SIZE_ABOVE_LIMIT" }]
      }
    }
  ],
  "data": null
}
```

| What was thrown | `status` | `code` | `message` |
|---|---|---|---|
| Domain or application exception | Declared in `HttpErrorsModule`, else that of ddd-kit, else 500 | Its code | Its message |
| `HttpException` of NestJS, such as that of a guard | Its own | Name of the status, such as `FORBIDDEN` | Its message; a list of messages goes in `errors` |
| Anything else | 500 | `INTERNAL_ERROR` | Generic |

From 500 on, the message is generic, there are no `errors`, and the error is logged once as `GraphQL request failed`, through the `ILogger` under `LOGGER` (also exported by `/graphql`) or else the `ConsoleLogger` of ddd-kit. NestJS also writes its own `ExceptionsHandler` entry for what a resolver throws, except an `HttpException`, whatever its status.

Syntax and validation errors, and a `GraphQLError` that you throw with a `code`, go out as they are. Without a `code`, it counts as anything else. As usual in GraphQL, the HTTP status of a response whose query ran is 200; a query that is refused before it runs answers 400, and an error of the `context` function 500, with its own `status` in the body.

### Complexity limit

The complexity of each operation is counted before any resolver runs. Above `maxComplexity`, it answers 400:

```json
{
  "errors": [
    {
      "message": "The query has a complexity of 1020, above the maximum of 500",
      "extensions": { "code": "QUERY_TOO_COMPLEX", "status": 400 }
    }
  ]
}
```

- Each field costs 1, and its selected fields add theirs. A field whose name starts with `__`, such as `__typename` or `__schema`, is free.
- A list costs the same whatever its page size, unless you declare otherwise: `orders { id name }` costs 3 for one order or for fifty.
- The `complexity` option of `@Query`, `@Field` and `@ResolveField` changes the cost of a field: a number, added to that of its selection, or a function, which gives the whole cost. Through an interface, a field costs the most that one of its objects declares.

For a list that should cost as many times as its page is long:

```ts
@Query(() => [Order], {
  complexity: ({ args, childComplexity }) => childComplexity * (args.criteria?.pagination?.pageSize ?? 10),
})
orders(@CriteriaArg(orderCriteria) criteria: Criteria) {}
```

Use your own default page size. The arguments are not checked yet when the function runs, but a field never costs less than 1.

### Not covered

- Subscriptions: the WebSocket server of `@nestjs/apollo` also runs queries and skips the limit.
- Schema-first inputs: `@CriteriaArg` and the input classes are code-first.
- Mercurius.
- Apollo Server 6, until `@nestjs/apollo` takes it.

## `/metrics`

It records metrics with [OpenTelemetry](https://opentelemetry.io), serves them to [Prometheus](https://prometheus.io) and can send them to other destinations. It works on Express and Fastify. The application installs `@opentelemetry/api`, `@opentelemetry/sdk-metrics` and `@opentelemetry/exporter-prometheus`.

```ts
import { MetricsModule } from '@jsisques/nestjs-kit/metrics';

@Module({
  imports: [ContextModule, CqrsModule.forRoot(), MetricsModule.forRoot({ token: process.env.METRICS_TOKEN })],
})
export class AppModule {}
```

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `token` | none | The bearer token that Prometheus sends |
| `allowAnonymous` | `false` | Without a `token`, serves the metrics to anyone |
| `path` | `/metrics` | Path of the endpoint |
| `readers` | none | Metric readers of OpenTelemetry, which get every metric too ([other destinations](#other-destinations)) |
| `http` | `true` | Records the duration of every HTTP request |
| `process` | `true` | Records the CPU, memory and event loop of the process |

Without a `token`, or with an empty one, `/metrics` is not served, unless `allowAnonymous` says that anyone may read the metrics. With `readers` the application starts and the path answers the 404 of the application; without them it does not start. With a token, any other one answers 401. Use a long random one, and give it to Prometheus:

```yaml
scrape_configs:
  - job_name: shop
    authorization:
      credentials: <METRICS_TOKEN>
    static_configs:
      - targets: ['shop:3000']
```

The route belongs to the HTTP adapter, as those of [`/health`](#health): the global prefix, the versioning, and the global guards, interceptors and pipes do not apply to it.

### Other destinations

`readers` takes [metric readers of OpenTelemetry](https://opentelemetry.io/docs/languages/js/exporters/), which the application creates with the exporter that it wants. Every metric reaches them, next to `/metrics`. For example, with OTLP over HTTP, after installing `@opentelemetry/exporter-metrics-otlp-http`:

```ts
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';

MetricsModule.forRoot({
  token: process.env.METRICS_TOKEN,
  readers: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter({ url: 'http://collector:4318/v1/metrics' }) })],
});
```

When the application closes, what is pending is sent. A failure to send it does not break the close, but it can delay it: each export may take up to the `exportTimeoutMillis` of the reader, 30 seconds by default, and the close waits for the one in progress and for a last one. Lower it if your platform kills the process sooner. For a signal such as `SIGTERM` to close the application, call `app.enableShutdownHooks()`.

OpenTelemetry says nothing of a failed export by default. To see them, give it a logger with `diag.setLogger(new DiagConsoleLogger())`, both of `@opentelemetry/api`.

### What it records

With the observability of `CqrsModule`, every command, query and batch of events:

| Metric | Type | Labels |
|---|---|---|
| `bus_message_total` | Counter | `message`, `outcome` (`success` or `error`) |
| `bus_message_duration` | Histogram, in milliseconds | The same |

A batch of several events is one message, whose `message` joins their names with commas.

Every HTTP request, unless `http` is `false`, with the names of the OpenTelemetry conventions:

| Metric | Type | Labels |
|---|---|---|
| `http_server_request_duration` | Histogram, in seconds | `http_request_method`, `http_response_status_code`, `http_route` |

- This one is in seconds; `bus_message_duration` is in milliseconds.
- `http_route` is the template, such as `/orders/:id`, never the URL. A request that matches no route has none, and neither has one that is rejected before a route is found, such as a body that Express cannot parse.
- A client that leaves before the answer is recorded without `http_response_status_code`.
- A stream is recorded when it ends, with its whole duration.
- On Express, a module middleware that answers by itself leaves its own pattern as the route, such as `/{*path}`.
- On Fastify, the preflights that CORS answers have the route `*`.
- `/health` and `/metrics` are recorded too. To leave them out of a query:

```promql
sum(rate(http_server_request_duration_count{http_route!~".*/(health|metrics)(/.*)?"}[5m]))
```

Every call of [`/grpc`](#grpc), with the names of the OpenTelemetry conventions. Its count is the number of calls:

| Metric | Type | Labels |
|---|---|---|
| `rpc_server_call_duration` | Histogram, in seconds | `rpc_system_name` (`grpc`), `rpc_method`, `rpc_status_code` |

- `rpc_method` has the service and the method, such as `notes.v1.Notes/Get`, and `rpc_status_code` the name of the code, such as `OK`. No label has an id, a token or a message.
- A method that no `.proto` file has is not recorded. One without a handler is, as `UNIMPLEMENTED`.
- A call that the client cancels is `CANCELLED`, and one over the rate limit `RESOURCE_EXHAUSTED`.
- A stream is recorded when it ends, with its whole duration. The health checks are recorded too.

The process, unless `process` is `false`, with the names of the OpenTelemetry conventions, read from Node.js on each scrape or export:

| Metric | Type | Labels |
|---|---|---|
| `process_cpu_time_total` | Counter, in seconds | `cpu_mode` (`user` or `system`) |
| `process_memory_usage` | Gauge, the resident memory in bytes | None |
| `v8js_memory_heap_used` | Gauge, in bytes | `v8js_heap_space_name` |
| `nodejs_eventloop_time_total` | Counter, in seconds | `nodejs_eventloop_state` (`active` or `idle`) |

The CPU use, in cores:

```promql
sum without (cpu_mode) (rate(process_cpu_time_total[5m]))
```

The utilization of the event loop, from 0 to 1:

```promql
rate(nodejs_eventloop_time_total{nodejs_eventloop_state="active"}[5m])
  / ignoring (nodejs_eventloop_state) sum without (nodejs_eventloop_state) (rate(nodejs_eventloop_time_total[5m]))
```

For your own metrics, inject `METRICS`, also exported by `/cqrs`:

```ts
constructor(@Inject(METRICS) private readonly metrics: IMetrics) {}

this.metrics.increment('orders.placed', { country: 'es' }); // orders_placed_total
this.metrics.observe('payment.duration', 120); // payment_duration
```

- Name metrics and tags with letters, digits, `.` and `_`, starting with a letter. Prometheus gets each `.` as `_`, so `a.b` and `a_b` collide.
- The buckets of your histograms go from 0 to 10000, meant for milliseconds.
- Use tags with few values, never ids: OpenTelemetry keeps up to 2000 combinations per metric and groups the rest under `otel_metric_overflow`.
- Metrics live in the memory of each instance and start from zero with it, so Prometheus has to scrape every instance.

## `/auth`

A global guard asks every route for a credential, and `IAuthenticator` and `IAuthorizer` of ddd-kit decide. The application provides them: the kit reads no token, and ships no JWT authenticator. It works on Express and Fastify.

```ts
import { AuthModule, AUTHORIZER } from '@jsisques/nestjs-kit/auth';

@Module({
  providers: [SessionAuthenticator, ApiTokenAuthenticator, { provide: AUTHORIZER, useClass: RoleAuthorizer }],
})
export class IdentityModule {}

@Module({
  imports: [
    ContextModule,
    IdentityModule,
    AuthModule.forRoot({
      credentials: {
        session: { authenticator: SessionAuthenticator, cookie: 'sid' },
        api: { authenticator: ApiTokenAuthenticator },
      },
    }),
  ],
})
export class AppModule {}
```

Each entry of `credentials` is one kind of credential, with the name that you choose:

| Field | Default | What it does |
|---|---|---|
| `authenticator` | required | Injection token of its `IAuthenticator`, in any module |
| `cookie` | none | The cookie that carries it. Without it, it is the token of `Authorization: Bearer` |

When a request carries several, the first one in `credentials` decides: if it is rejected, the answer is 401 and the rest are not tried.

```ts
@RequirePermissions('orders.read')
@Controller('orders')
export class OrdersController {
  @Get()
  list(@CurrentPrincipal() { userId }: ICurrentPrincipal) {}

  @RequirePermissions('orders.write')
  @Post()
  place() {}
}

@Public()
@Controller('sign-in')
export class SignInController {}
```

| Request | Answer |
|---|---|
| Without a credential, or with one that its authenticator rejects with `UnauthenticatedException` or resolves without a `userId` | 401; the route does not run |
| The `IAuthorizer` denies one of the permissions of the controller or the route | 403; the route does not run |
| The authenticator or the authorizer fails for another reason | 500, or the status that `HttpErrorsModule` declares for its code |
| To a `@Public()` route | It runs without a principal, whatever credential comes |

`@RequirePermissions` wins over `@Public()`, and without an `AUTHORIZER` its routes answer 500.

### Who runs the request

`currentExecutionContext()` returns the `userId` and `tenantId`, as always. `currentPrincipal()` adds the `credential`, in a route, in the handlers of the commands, queries and events that it sends, and in the tools of [`/mcp`](#mcp), where it is `mcp`:

```ts
import { currentPrincipal } from '@jsisques/nestjs-kit/auth';

const github = currentPrincipal()?.credential === 'mcp' ? this.bot : this.user;
```

It is `undefined` without an authenticated request, such as in a message that comes from the outbox: put the credential in the message if its handler needs it.

### In GraphQL resolvers

The guard also runs for the queries and mutations of [`/graphql`](#graphql), with the same `credentials` and decorators. There is nothing to configure:

```ts
@Resolver(() => Order)
export class OrdersResolver {
  @Query(() => [Order], { nullable: true })
  orders(@CurrentPrincipal() { userId }: ICurrentPrincipal) {}

  @RequirePermissions('orders.write')
  @Mutation(() => Order, { nullable: true })
  placeOrder() {}

  @Public()
  @Query(() => String)
  version() {}
}
```

- **Each field answers for itself.** Without a valid credential, or without a permission, that field does not run and the others do. If its type does not accept `null`, GraphQL leaves the whole `data` as `null`: the other queries run anyway, but the mutations after it do not.
- **The client reads the error in `extensions`:** `{ "code": "UNAUTHORIZED", "status": 401 }` or `{ "code": "FORBIDDEN", "status": 403 }`. The HTTP status is 200, and no `WWW-Authenticate` is sent.
- **The credential is authenticated once per request**, however many fields it asks for. The permissions are checked in each field.
- **A `@Public()` field may see a principal** when it shares the request with one that is not public: do not rely on it being `undefined`.
- **Fields of an object (`@ResolveField`).** NestJS runs no guard for them unless `GraphqlModule.forRoot` has `fieldResolverEnhancers: ['guards']`. Without it, the application does not start if one of them, or its class, has `@RequirePermissions`. The `GraphQLModule` of NestJS, used directly, ignores that permission without saying so. With it, every `@ResolveField` needs a credential unless it is `@Public()`, and the permissions are checked for each item of a list.

### In gRPC methods

The guard also runs for the methods of [`/grpc`](#grpc), with the same `credentials` and decorators. There is nothing to configure: the client sends `authorization: Bearer <token>` in the metadata.

- **Cookies are ignored.** They are for browsers, so only the credential without `cookie` works. If all of yours have one, only the `@Public()` methods answer.
- Without a valid credential the call ends in `UNAUTHENTICATED`, and without a permission in `PERMISSION_DENIED`. The handler does not run.
- **The credential of a stream is checked once, when it opens.** One that expires or is revoked later does not end it: close long streams in the application.
- The health service and the reflection need no credentials.
- The certificate of a client (mutual TLS) is not a credential of the kit. Pass `credentials` to `connectGrpc` to require one, next to the token.

### What it does not cover

- **CSRF.** Browsers send the cookie on their own: set `SameSite`, `HttpOnly` and `Secure` on it.
- **Routes that are not controllers.** `/health` and `/metrics` do not go through guards.
- **WebSockets.** The guard rejects every message of a gateway that is not `@Public()`; authenticate those in the application.
- **Microservices.** NestJS runs no global guard for one that `connectMicroservice` adds, so its handlers are open. With `inheritAppConfig: true`, the guard rejects those that are not `@Public()`. The guard authenticates only the microservice of [`/grpc`](#in-grpc-methods), which needs no `inheritAppConfig`.

## `/rate-limit`

It limits how many requests a client can send, over REST, GraphQL, MCP and [gRPC](#in-grpc-calls). The request over the limit answers 429 with `Retry-After`, and runs no handler, resolver or tool. It works on Express and Fastify.

```ts
import { RateLimitModule } from '@jsisques/nestjs-kit/rate-limit';

@Module({
  imports: [HttpErrorsModule.forRoot(), RateLimitModule.forRoot({ limit: 100, windowMs: 60_000 })],
})
export class AppModule {}
```

| Option | Default | What it does |
|---|---|---|
| `limit` | required | The requests that a client can send in one window |
| `windowMs` | required | How long a window lasts, in milliseconds |
| `key` | the IP address | Who the client is |
| `redis` | none | The options of a Redis connection, to share the counts between instances |

The application does not start unless `limit` and `windowMs` are integers above 0.

- **One count per client**, for every route, `/graphql`, `/trpc` and `/mcp`. Each request counts once, also a GraphQL request with many fields, and one that matches no route or ends in 401.
- **The limit comes before authentication**, so an invalid credential does not avoid it. There is no second limit after it. Only what `app.use()` adds before the start runs first.
- **The window is fixed.** It starts with the first request. A client can send up to twice the limit around its end.
- `/health` and `/metrics` are never limited. Preflights that `app.enableCors()` answers are not counted, and a 429 carries its CORS headers.
- With `HttpErrorsModule` the 429 is Problem Details. Each application must import it: without it, the answer is that of NestJS.

### Decorators

```ts
@Controller('sessions')
export class SessionsController {
  @RateLimit({ limit: 5, windowMs: 60_000 })
  @Post()
  signIn() {}

  @SkipRateLimit()
  @Get('public-key')
  publicKey() {}
}
```

| Decorator | What it does |
|---|---|
| `@RateLimit({ limit, windowMs })` | The route has this limit and its own count, instead of the general ones |
| `@SkipRateLimit()` | The route is never limited, and its requests are not counted |

Both go on methods of controllers only. **They have no effect on GraphQL resolvers or MCP tools.** On Express, the versions of one path by header or media type, and its controllers of several hosts, share their limits: a request counts in all of them, and is not limited only if all of them skip it. Fastify does not start with several hosts on one path.

### Client and proxy

By default the client is the IP address that the adapter gives. `X-Forwarded-For` is read only if the application trusts its proxy. Behind a proxy that it does not trust, every client has the address of the proxy and shares one count.

```ts
// Express, with the addresses of your proxy
const app = await NestFactory.create<NestExpressApplication>(AppModule);
app.set('trust proxy', '10.0.0.0/8');

// Fastify
const app = await NestFactory.create(AppModule, new FastifyAdapter({ trustProxy: '10.0.0.0/8' }));
```

Trust only the addresses of your proxy: with `true`, a client writes its own address. Fastify trusts nobody with a number of proxies, such as `1`. An IPv6 address counts by its /64, and an IPv4-mapped one as its IPv4.

### In gRPC calls

The calls of [`/grpc`](#grpc) add to the same counts, in memory and in Redis: a client that uses HTTP and gRPC has one limit for both. There is nothing to configure.

- Over the limit the call ends in `RESOURCE_EXHAUSTED`, before its message is read. The trailer `retry-after` has the seconds to wait, as the header of HTTP.
- A stream counts once, when it opens. How many are open at once is limited by [`connectGrpc`](#streams).
- `@RateLimit` and `@SkipRateLimit` work on the methods.
- `key` receives the metadata in `headers`, without the cookies.
- **The address is that of the connection.** `x-forwarded-for` is not read, also when the HTTP side trusts its proxy. Behind a proxy or a mesh every client shares one count, unless you set a `key`.
- The health service and the reflection are never limited, and a method that does not exist is not counted.

### A key per user

`key` receives the request and the `ModuleRef` of the application, and returns a string, or nothing to count by IP address. It can be async.

```ts
import { UnauthenticatedException, type IAuthenticator } from '@jsisques/ddd-kit/transport';

RateLimitModule.forRoot({
  limit: 100,
  windowMs: 60_000,
  key: async (request, moduleRef) => {
    const token = request.headers.authorization?.slice('Bearer '.length);
    if (!token) return undefined;
    const authenticator = moduleRef.get<IAuthenticator>(ApiTokenAuthenticator, { strict: false });
    return (await authenticator.authenticate(token)).userId;
  },
});
```

- An invalid credential, which is an `UnauthenticatedException` or an `UnauthorizedException` of NestJS, counts by IP address.
- **An address with `limit` invalid credentials in one window gets 429 for every request until the window ends**, also with a valid credential, and `key` does not run. Otherwise it could go on trying credentials. Whoever shares that address waits too. Requests without a credential do not count for this.
- Any other error is answered as an exception of the application, a 500 by default. The request does not run, and counts by IP address.
- `key` runs on the other requests that are not skipped, before `/auth` authenticates them: keep it cheap.

> **Warning:** return a key only from verified input. With a key from a header or a token that nobody verified, a client changes it in each request and avoids the limit.

### Redis

Without `redis`, each instance counts in its own memory, up to 100 000 clients. With more than one instance, each allows the whole limit. Add `redis` to share the counts, after installing `ioredis`:

```ts
RateLimitModule.forRoot({
  limit: 100,
  windowMs: 60_000,
  redis: { host: 'redis', port: 6379, keyPrefix: 'shop:' },
});
```

- It takes the [options of ioredis](https://redis.github.io/ioredis/index.html#RedisOptions), not a client. `commandTimeout` and `socketTimeout` are 500 ms unless you set them. The offline queue is always off.
- Set a `keyPrefix` for each application that shares a Redis, or they share counts.
- The keys are hashes: Redis holds no address or user id.
- **When Redis is down**, the application starts and serves, and each instance counts in memory until Redis is back. The log has one `Redis error` per outage. It is written to `LOGGER` of `/logging`, else to the console.
- The connection closes with the application.

## `/tracing`

It adds to the [OpenTelemetry](https://opentelemetry.io) traces of the application what only the kit knows: which handler ran, and which command an event came from. The application installs `@opentelemetry/api`, starts the SDK and chooses where the traces go. Import `TracingModule` once, in the root module of every process, also of those that only consume events:

```ts
import { TracingModule } from '@jsisques/nestjs-kit/tracing';

@Module({ imports: [ContextModule, TracingModule, LoggingModule.forRoot(), CqrsModule.forRoot()] })
export class AppModule {}
```

It has no options. Without an SDK it records and sends nothing.

| What | In the trace |
|---|---|
| Command or query | One span named as its handler, such as `PlaceOrderHandler`. It includes the middlewares, so also the commit of the unit of work |
| Domain event | One span for each handler |
| Integration event | One span for each attempt of its handler, in the trace of the command that appended the event to the outbox, also after a retry or the replay of a dead letter |
| [Job](#jobs) | One span for each run, named as its queue, in the trace of who published it, also after a retry. The run of a schedule starts a trace |
| Log entry of `/logging` | `trace_id` and `span_id` of the span in which it was written |

A handler that fails marks its span as an error, with the name of the error in `error.type`. **The spans of the kit have no payloads, headers, tokens or error messages**: read the message in the log, which has the `trace_id`.

The outbox of `/mikro-orm` and `/typeorm` stores the trace in the event, in a field `traceContext`. It needs no migration, and events stored before are delivered as always. Another `IOutbox` does not store it.

A job of `/jobs` has it in the `telemetry.metadata` option of BullMQ, as JSON. Whoever adds jobs without the kit can write a `traceparent` there: `{"traceparent":"00-…"}`. A [backend of your own](#a-backend-of-your-own) gets it as `traceContext`, and has to give it back.

### A complete example with OTLP

The HTTP requests and the database come from the public instrumentations. Install the SDK, the exporter and the instrumentations:

```sh
npm install @opentelemetry/api@~1.10.0 @opentelemetry/sdk-node @opentelemetry/sdk-trace @opentelemetry/exporter-trace-otlp-proto @opentelemetry/instrumentation-http @opentelemetry/instrumentation-pg
```

```ts
// src/tracing.ts
import { PrivateDataRemover } from '@jsisques/nestjs-kit/tracing';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace';

export const sdk = new NodeSDK({
  serviceName: 'shop',
  spanProcessors: [
    // Without it, the traces have data of the users: see below.
    new PrivateDataRemover(),
    new BatchSpanProcessor({
      // If nothing answers, the shutdown waits for this time. By default it is 10 seconds, when Docker kills the process.
      exporter: new OTLPTraceExporter({ url: 'http://localhost:4318/v1/traces', timeoutMillis: 3_000 }),
    }),
  ],
  // Only traces: by default the SDK also sends metrics and logs.
  metricReaders: [],
  logRecordProcessors: [],
  // Without requireParentSpan, each pass of the outbox relay makes its own trace.
  instrumentations: [new HttpInstrumentation(), new PgInstrumentation({ requireParentSpan: true })],
});

sdk.start();
```

```ts
// src/app.module.ts
import { sdk } from './tracing.js';

@Injectable()
export class TracingShutdown implements OnApplicationShutdown {
  // Sends the spans that are still pending.
  async onApplicationShutdown(): Promise<void> {
    await sdk.shutdown();
  }
}

@Module({
  imports: [
    ContextModule,
    TracingModule,
    LoggingModule.forRoot(),
    TypeOrmModule.forRoot({ type: 'postgres', url, entities }),
    TypeOrmPersistenceModule.forRoot(),
    CqrsModule.forRoot({ commandMiddlewares: [UNIT_OF_WORK_MIDDLEWARE] }),
    MessagingModule.forRoot({ backend: { type: 'redis', url: redisUrl }, relay: { queues: ['orders'] }, consumer: { queue: 'orders' } }),
  ],
  providers: [TracingShutdown],
})
export class AppModule {}
```

Call `app.enableShutdownHooks()`, and load `tracing.js` before the application, so it can instrument what the application imports:

```sh
docker run --rm -p 4318:4318 -p 16686:16686 jaegertracing/all-in-one:1.76.0
node --import ./dist/tracing.js dist/main.js
```

A request then gives one trace, here in Jaeger on `http://localhost:16686`:

```text
POST
  PlaceOrderHandler
    pg.query:START TRANSACTION
    GetPriceHandler
    pg.query:INSERT (the outbox)
    pg.query:COMMIT
    ShipOrder  (error)
    ShipOrder  (the retry)
```

- This example was run as ES modules on Node.js 22, 24 and 26, with Express and Fastify.
- An instrumentation of a package that is itself an ES module, unlike `pg`, also needs the [loader hook](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/esm-support.md) of OpenTelemetry.
- The span of a gRPC call comes from [another instrumentation](#grpc-calls), which needs that hook.
- **BullMQ needs no instrumentation.** The event carries the trace, and a job has it in its options. `@appsignal/opentelemetry-instrumentation-bullmq` 0.9 does not declare support for BullMQ 6.

#### Private data in the other spans

The spans of the kit have no private data, but the public instrumentations decide what they record. **With `/mikro-orm`, that of `pg` exports the values of every statement**: MikroORM writes them in the text of the SQL, and has no option to send them apart. TypeORM sends them apart, except some numbers, such as the ids of a page with joins.

`PrivateDataRemover` is a span processor that cleans the spans of the whole process before they are exported, in any place of `spanProcessors`:

| In the span | What it does |
|---|---|
| `db.query.text` | Changes the strings, numbers, booleans and comments to `?`: `insert into "note" ("id", "title") values (?, ?)` |
| `url.query` | Removes it. It has the filters of the lists and the input of the tRPC queries |
| `url.full`, of the requests that the application sends | Removes the query string |
| Message of the status of a failed span | Removes it. That of `pg` is the message of PostgreSQL, which can quote a value. The span is still an error |

- It leaves the rest as it is, such as an id in `url.path`, a `null` in a statement, or the events and attributes that the application adds.
- It masks the SQL of PostgreSQL, which is what the kit supports. Another database can write its strings in another way, and strings between `$$` are not masked.
- It knows the names of the attributes in the table, which `@opentelemetry/instrumentation-pg` 0.80 and `@opentelemetry/instrumentation-http` 0.303 write. Older versions can use others, such as `db.statement` or `http.url`, which it does not clean.
- It needs an SDK that calls `onEnding`, which OpenTelemetry marks as experimental: an SDK without it would export the data. It was tried with `@opentelemetry/sdk-trace` 3.2. After you update the SDK, look for a value of a request in your traces.

### gRPC calls

The span of a call of [`/grpc`](#grpc) comes from `@opentelemetry/instrumentation-grpc`, and the commands and queries of the call hang from it. It goes on with the trace of the `traceparent` in the metadata.

NestJS loads grpc-js as an ES module import, so the instrumentation needs the loader hook. Without it there is no error: the call has no span, and each command starts a trace of its own.

```sh
npm install @opentelemetry/instrumentation @opentelemetry/instrumentation-grpc
```

```ts
// src/tracing.ts, before the SDK
import { register } from 'node:module';
import { GrpcInstrumentation } from '@opentelemetry/instrumentation-grpc';

register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

// and in the NodeSDK
instrumentations: [new HttpInstrumentation(), new GrpcInstrumentation()],
```

```text
grpc.notes.v1.Notes/Save
  SaveNoteHandler
    CountNotesHandler
```

- Node.js 26 warns that `module.register()` is deprecated. It works.
- The instrumentation, tried in its version 0.303, does not export the span of a call whose deadline passes, and gives the status 0 to a cancelled stream. Read both in [`rpc_server_call_duration`](#what-it-records).
- A call over the rate limit, or of a method that does not exist, has no span. The health checks have one.

### Correlation id and trace id

| | Correlation id | Trace id |
|---|---|---|
| What it answers | Which entries and events come from one request | How long each part took, and which failed |
| Who creates it | [`ContextModule`](#context), or the client in `x-correlation-id` | OpenTelemetry, or the caller in `traceparent` |
| Where it is | Always: in the logs, the events and the response | Only with an SDK: in the traces and in the logs |
| How long it is kept | As long as the logs and events | As long as the traces, which may keep only a sample |

Give the correlation id to a user or to support, and go from it to the trace with the `trace_id` of any of its log entries. The two are equal only when a request brings a `traceparent` and no `x-correlation-id`. Neither proves who sent a request.

## `/trpc`

It serves [tRPC](https://trpc.io) 11 routers that are providers of NestJS, with the context, the errors, the authentication and the limits of the kit. It works on Express and Fastify.

```sh
npm install @trpc/server
```

```ts
import { requirePermissions, trpc } from '@jsisques/nestjs-kit/trpc';

@Injectable()
export class NoteRouter {
  constructor(
    @Inject(COMMAND_BUS) private readonly commands: ICommandBus,
    @Inject(QUERY_BUS) private readonly queries: IQueryBus,
  ) {}

  readonly router = trpc.router({
    list: trpc.procedure.query(() => this.queries.ask(new FindNotes())),
    create: trpc.procedure
      .use(requirePermissions('notes.write'))
      .input(noteCreateSchema)
      .mutation(({ input }) => this.commands.dispatch(new CreateNote(input.text))),
  });
}
```

```ts
import { TrpcModule, type TrpcRouterOf } from '@jsisques/nestjs-kit/trpc';

const routers = { notes: NoteRouter };
export type AppRouter = TrpcRouterOf<typeof routers>;

@Module({
  imports: [
    ContextModule,
    CqrsModule.forRoot(),
    AuthModule.forRoot({ credentials: { session: { authenticator: SessionAuthenticator, cookie: 'sid' } } }),
    NotesModule, // provides NoteRouter
    TrpcModule.forRoot({ routers, maxBatchSize: 10, maxSubscriptions: 5 }),
  ],
})
export class AppModule {}
```

The key of each router is its name in the client: `notes.create`. The routers are listed, not discovered, because the client needs their type.

| Option of `forRoot` | Default | What it does |
|---|---|---|
| `routers` | required | The classes with a `router`, by name. Any module can provide them |
| `maxBatchSize` | required | The calls that one request can carry. Over it, none runs and the answer is 400 |
| `maxSubscriptions` | required | The subscriptions that each user, or each IP address without one, can have open in one instance |
| `maxSubscriptionMs` | 15 minutes | How long a subscription stays open before the client has to reconnect |
| `path` | `/trpc` | Path of the endpoint |
| `allowAnonymous` | `false` | Starts without [`/auth`](#auth), and serves every procedure to anyone. With `/auth` it changes nothing |

The application does not start if a limit is not an integer above 0, if no module provides a router, or without `ContextModule`.

Build every procedure with `trpc` of the kit: `router`, `mergeRouters`, `middleware`, `procedure` and `publicProcedure`. The application does not start with one of another `initTRPC`, which would run without authentication, nor with a `lazy` router, which cannot be checked, nor with `errors()` in a procedure, which replaces the errors of the kit.

### Who can call a procedure

| Procedure | Who can call it |
|---|---|
| `trpc.procedure` | Any request with a credential of [`/auth`](#auth) |
| `trpc.procedure.use(requirePermissions('a', 'b'))` | A user with every permission, also those of the procedure that it extends |
| `trpc.publicProcedure` | Anyone |

A call without a credential answers 401, and one without a permission 403. In a batch only that call fails, and the credential is verified once for all of them. `currentPrincipal()` tells who calls, as in a route.

Put `requirePermissions` before `.input()`: tRPC runs them in order, and after it a user without the permission would see what is wrong with their input. It needs `AuthModule`.

### Errors

The error of a call has the `code` and `status` of the kit in `data.problem`:

```json
{
  "error": {
    "message": "The request is not valid: 1 problem",
    "code": -32600,
    "data": {
      "code": "BAD_REQUEST",
      "httpStatus": 400,
      "path": "notes.create",
      "problem": { "code": "INVALID_REQUEST", "status": 400, "errors": [{ "pointer": "#/text", "detail": "is required" }] }
    }
  }
}
```

An exception gives the same code and status as in REST, with the statuses of `HttpErrorsModule`. From 500 on the message is generic, and the error is logged once as `tRPC call failed`, through the `ILogger` under `LOGGER` (also exported by `/trpc`) or else the `ConsoleLogger` of ddd-kit. The `AbortError` of a call whose client has left and the 503 of a subscription refused during the shutdown are not logged. The stack is never sent, whatever `NODE_ENV` is.

What is refused before tRPC reads the request is answered as in any route, with Problem Details if `HttpErrorsModule` is imported: the 429 of `/rate-limit`, a body that is not valid JSON, and the 415 of a form.

A `TRPCError` that you throw keeps its code. Prefer the exceptions of your domain, which give the same answer in every transport.

### Subscriptions

They go over SSE, with an async generator:

```ts
changes: trpc.procedure.subscription(async function* ({ signal }) {
  for await (const [note] of on(noteEvents, 'changed', { signal })) yield note;
}),
```

- **Pass `signal` to whatever the generator waits for.** It is aborted when the client leaves. Without it, the generator only ends at its next `yield`.
- **It ends after `maxSubscriptionMs`,** and the client reconnects and is authenticated again. Until then, a token that expires or is revoked keeps its subscription. To lose no event in between, use [`tracked`](https://trpc.io/docs/server/subscriptions#tracked) of tRPC.
- **It writes a ping every 15 seconds while it has no events,** so that a proxy does not close it for being idle: keep the idle timeout of the proxy above that. The client does not see it as an event. If nothing arrives for 45 seconds, the client of tRPC reconnects on its own.
- **A client that vanishes keeps its place until `maxSubscriptionMs`,** such as after a change of network, because nothing tells the server. If it has no other place left when it reconnects, it waits for that one: leave room in `maxSubscriptions`, or lower `maxSubscriptionMs`.
- **It ends when the application shuts down,** so it does not hold it. The client reconnects to another instance.
- **Its errors are events of a 200.** Read the status in `error.data.problem.status`. Over `maxSubscriptions` it is 429, and the client of tRPC tries again every few seconds until a place is free.
- **Behind a proxy, trust it** as in [`/rate-limit`](#client-and-proxy). Otherwise every anonymous client has the address of the proxy, and they share one `maxSubscriptions`.

Use a subscription for whatever stays open. A query that returns a generator, for `httpBatchStreamLink`, has none of these limits.

### The frontend

```sh
npm install @trpc/client @trpc/server
```

Use the same version of both as the server, and import only the type of the router:

```ts
import { createTRPCClient, httpBatchLink, httpSubscriptionLink, splitLink } from '@trpc/client';
import type { AppRouter } from '@app/api';

const url = 'https://api.example/trpc';

export const client = createTRPCClient<AppRouter>({
  links: [
    splitLink({
      condition: (op) => op.type === 'subscription',
      true: httpSubscriptionLink({ url, eventSourceOptions: () => ({ withCredentials: true }) }),
      false: httpBatchLink({ url, maxItems: 10, fetch: (input, init) => fetch(input, { ...(init as RequestInit), credentials: 'include' }) }),
    }),
  ],
});
```

- **`maxItems` has to be `maxBatchSize` or less.** The client then splits a longer batch.
- **A cookie** needs `credentials` when the API is in another origin, as above. **A token** goes in the `headers` option of `httpBatchLink`. The `EventSource` of browsers sends no headers, so a subscription with a token needs [another one](https://trpc.io/docs/client/links/httpSubscriptionLink#custom-headers-through-ponyfill). The kit does not read `connectionParams`.
- **A subscription that is rejected** with 401 or 403 ends in `onError`. The client only tries again on its own when the connection is lost, over `maxSubscriptions`, or from 500 on. Meanwhile the error is in `onConnectionStateChange`, not in `onError`.
- **The errors** become those of REST with `toProblemDetailsErrorFromTRPC` of ddd-kit:

```ts
import { toProblemDetailsErrorFromTRPC } from '@jsisques/ddd-kit/presentation';

try {
  await client.notes.create.mutate({ text });
} catch (error) {
  if (!(error instanceof TRPCClientError)) throw error;
  // Without `data`, tRPC did not write the answer: it can be the 429 of the rate limit.
  const status = (error.meta?.response as Response | undefined)?.status;
  throw toProblemDetailsErrorFromTRPC({ error: error.shape }, error.data?.httpStatus ?? status ?? 500);
}
```

A `Date` arrives as text, as in REST, and the types say so: a transformer cannot be set.

### Limits, metrics and traces

- [`/rate-limit`](#rate-limit) counts each request once, however many calls it carries: it is why `maxBatchSize` is required.
- [`/metrics`](#metrics) records one route for all the procedures, without their names or inputs.
- With [`/tracing`](#tracing), each call has a span with the name of its procedure.

### Not covered

- `multipart/form-data` and binary bodies: they answer 415. Upload files to a REST route.
- On Express, a mutation through `httpLink` whose input is a text, a number, a boolean or `null`: the JSON parser of NestJS answers 400. `httpBatchLink` has no such limit. Otherwise use an object, or call `app.useBodyParser('json', { strict: false })` before `listen`, which applies to every route.
- Subscriptions over WebSocket.

## `/grpc`

It serves the gRPC methods of your controllers next to HTTP, in the same process and on a port of its own. It uses the [gRPC transport of NestJS](https://docs.nestjs.com/microservices/grpc), and adds the context, the errors and the health of the kit. It works with Express and Fastify.

```sh
npm install @nestjs/microservices @grpc/grpc-js @grpc/proto-loader
npm install grpc-health-check # only with HealthModule
npm install @grpc/reflection  # only with the reflection option
```

Write the service in a `.proto` file, and copy it next to the code in your build:

```proto
syntax = "proto3";
package notes.v1;

service Notes {
  rpc Get(GetNoteRequest) returns (Note);
  rpc Watch(WatchNotesRequest) returns (stream Note);
}

message GetNoteRequest { string id = 1; }
message WatchNotesRequest {}
message Note { string id = 1; string text = 2; }
```

```ts
// src/main.ts
import { fileURLToPath } from 'node:url';
import { connectGrpc } from '@jsisques/nestjs-kit/grpc';

const app = await NestFactory.create(AppModule);
connectGrpc(app, {
  url: '0.0.0.0:50051',
  package: 'notes.v1',
  protoPath: fileURLToPath(new URL('./notes.proto', import.meta.url)),
});
app.enableShutdownHooks();
await app.startAllMicroservices();
await app.listen(3000);
```

Call `connectGrpc` before `startAllMicroservices()`. The port opens once the modules have started.

> **Configure HTTP before `startAllMicroservices()`.** It starts the modules, and with them the routes: a `useGlobalGuards`, a `setGlobalPrefix` or an `enableCors` between it and `listen()` has no effect on them, and NestJS does not warn. Await it before you call `listen()`.

The methods are those of any NestJS controller, listed in the `controllers` of a module:

```ts
@Controller()
export class NotesController {
  constructor(@Inject(QUERY_BUS) private readonly queries: IQueryBus) {}

  @GrpcMethod('Notes', 'Get')
  get(@Payload({ schema: GetNoteSchema }) { id }: GetNote) {
    return this.queries.ask(new FindNote(id));
  }

  @GrpcMethod('Notes', 'Watch')
  watch(): Observable<Note> {
    return new Observable((subscriber) => {
      const changed = (note: Note) => subscriber.next(note);
      noteEvents.on('changed', changed);
      // Runs when the call ends, also when the client leaves.
      return () => void noteEvents.off('changed', changed);
    });
  }
}
```

The `schema` of `@Payload` is checked by the pipe of [`HttpErrorsModule.forRoot`](#validation). Without it or a pipe of your own, nothing checks it.

| Option of `connectGrpc` | Default | What it does |
|---|---|---|
| `url` | `localhost:5000` | Address and port to listen on |
| `package` | required | The proto packages to serve |
| `protoPath` | none | The `.proto` files |
| `reflection` | `false` | Lets any client list the services and their messages ([reflection](#reflection)) |
| `gracePeriod` | `10000` | Milliseconds that the calls in progress have to finish at shutdown. `0` cuts them at once |
| `credentials` | none, so no TLS | `ServerCredentials` of grpc-js |
| `maxStreams` | no limit | The streams that each user, or each IP address without one, can have open in one instance ([streams](#streams)) |
| `channelOptions` | up to 100 streams per connection | The options of grpc-js ([streams](#streams)) |
| Any other option of the gRPC transport of NestJS | that of NestJS | Passed as it is, such as `loader`, `packageDefinition`, `maxReceiveMessageLength`, `keepalive` or `maxPendingResponses` |

`gracefulShutdown` belongs to the kit and cannot be set.

> **The port is plain text unless you pass `credentials`.** Pass them, or keep it behind a proxy or a mesh that adds TLS.

### Context

Each call runs in its own execution context, open before the guards run. `currentExecutionContext()` returns it, also in the commands, queries and events that the call sends, and in the log entries.

- The correlation id is the `x-correlation-id` of the metadata, else the trace id of `traceparent`, else a new one. The answer carries it in `x-correlation-id`: in the metadata, or in the trailers of a call that fails before it answers.
- `userId` and `tenantId` are `null`. No metadata sets them. A guard can, with [`setPrincipal`](#user-and-tenant), after it has verified who calls.
- The context lasts as long as the call, also in a stream.
- A command or a query takes the correlation id of the call. An event carries its own: create it with `currentExecutionContext()?.correlationId`, or it gets a new one.
- `@Ctx()` gives the metadata of the call.

### Guards, pipes, filters and interceptors

The **global guards and pipes** of the application apply to gRPC, also those of request scope. Without them, a method would be open that the application believes closed.

A global guard must handle `context.getType() === 'rpc'`, because there is no HTTP request:

```ts
canActivate(context: ExecutionContext): boolean {
  if (context.getType() === 'rpc') return this.allowCall(context.switchToRpc().getContext<Metadata>());
  return this.allowRequest(context.switchToHttp().getRequest());
}
```

The **global filters and interceptors** of the application do not apply: they are written for HTTP. To add those that know gRPC, use the microservice that `connectGrpc` returns, before it starts. Do not use `inheritAppConfig`.

With [`/auth`](#in-grpc-methods), every method that is not `@Public()` asks for a bearer token.

### Errors

A failed call ends with the gRPC code of its status, by the rules of ddd-kit. The statuses are those of `HttpErrorsModule`, or of ddd-kit without it. The trailers carry `grpc-status-details-bin`, with the `code` of the kit as the `reason` of an `ErrorInfo` and, for an `InvalidRequestException`, its `errors` as a `BadRequest`.

| Status of the exception | gRPC code |
|---|---|
| 400, 422 | `INVALID_ARGUMENT` |
| 401 | `UNAUTHENTICATED` |
| 403, and a guard that returns `false` | `PERMISSION_DENIED` |
| 404 | `NOT_FOUND` |
| 409 | `ABORTED` |
| 429 | `RESOURCE_EXHAUSTED` |
| 501 | `UNIMPLEMENTED` |
| 503 | `UNAVAILABLE` |
| 504 | `DEADLINE_EXCEEDED` |
| Any other below 500 | `FAILED_PRECONDITION` |
| Any other from 500 on, and anything else | `INTERNAL` |

- An `HttpException` of NestJS keeps its status. A list of messages, such as that of a `ValidationPipe`, is joined into one.
- Below 500 the message of the exception is sent. From 500 on the message is generic, and the error is logged once as `gRPC call failed`, through the `ILogger` under `LOGGER` (also exported by `/grpc`) or else the `ConsoleLogger` of ddd-kit.
- A stream that fails in the middle ends with the same codes.
- An `RpcException` with a numeric `code` keeps it, with its message, and is not logged: `new RpcException({ code: status.ALREADY_EXISTS, message: 'Taken' })`. One with only a text, with `UNKNOWN`, `INTERNAL` or `DATA_LOSS`, or that wraps the error of another service, counts as anything else, because its text is not for this client.
- A handler that answers `null` or something that the message cannot hold ends in `INTERNAL`, also logged. So does an error that a `@GrpcStreamCall` emits.

### Health

With [`HealthModule`](#health), the port serves `grpc.health.v1.Health`, from the same indicators as `/health/ready`. It says `NOT_SERVING` when an indicator fails and while the application closes. Without `HealthModule` there is no health service.

- Ask for the empty name, or for a service such as `notes.v1.Notes`: all have the health of the application. `Check` of an unknown name ends in `NOT_FOUND`.
- `Watch` tells a change up to 5 seconds late, because it polls the indicators while someone watches.
- It needs no credentials and has no rate limit, also with `/auth` and `/rate-limit`, and `Check` runs your indicators. Keep the port off the public network.

### Reflection

`reflection: true` lets tools such as `grpcurl` list the services without the `.proto` files. **It needs no credentials, so keep it off in a public environment.**

### Streams

- A connection can have 100 calls open at once, streams or not; the client holds the next ones until one ends. Change it with `channelOptions: { 'grpc.max_concurrent_streams': 500 }`. A client can open more connections, so this does not limit its streams.
- **Set `maxStreams` to limit the streams of each client**, over all of its connections: `connectGrpc(app, { ..., maxStreams: 5 })`. It counts by the user and tenant that a guard set, such as that of `/auth`, and else by IP address. Over it, a new stream ends in `RESOURCE_EXHAUSTED` before its handler runs, and the open ones go on.
  - Its place is free again when the stream ends, the client cancels it, its deadline passes or its connection closes. A client that vanishes without closing it keeps its place until the server notices: set `keepalive`.
  - Only the methods that answer with a stream count. A stream of the client with one answer does not, nor do the health and the reflection.
  - The limit is of each instance and of each `connectGrpc`. Behind a proxy, every client without a user has its address and shares one count.
- When the client cancels a call or its deadline passes, the `Observable` that the handler returned is unsubscribed. Release what it holds in its teardown.
- A handler that returns a `Promise` runs to its end. In a long one, check `cancelled` of the call, the third argument of a `@GrpcMethod`.
- **The requests of a cancelled stream complete, they do not fail.** A handler that acts on completion, such as with `toArray()`, gets only part of them: check `cancelled` before you change anything.

### Shutdown

On `SIGTERM`, with `app.enableShutdownHooks()`, the port takes no new calls and the calls in progress finish, before the modules are destroyed. Those still running after `gracePeriod` are cut.

- A stream that never ends holds the shutdown for the whole `gracePeriod`.
- The HTTP server closes after the calls have drained. Give the process more time to stop than `gracePeriod`.

### A client in a test

It calls the application through the port, with `@grpc/grpc-js`:

```ts
import { fileURLToPath } from 'node:url';
import { credentials, loadPackageDefinition, Metadata, type ServiceClientConstructor, type ServiceError } from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { connectGrpc } from '@jsisques/nestjs-kit/grpc';
import { afterAll, beforeAll, expect, it } from 'vitest';

const protoPath = fileURLToPath(new URL('./notes.proto', import.meta.url));
let app: INestApplication;
let client: InstanceType<ServiceClientConstructor>;

beforeAll(async () => {
  app = await NestFactory.create(AppModule, { logger: false });
  connectGrpc(app, { url: '127.0.0.1:50051', package: 'notes.v1', protoPath });
  await app.startAllMicroservices();

  const { notes } = loadPackageDefinition(loadSync(protoPath)) as unknown as {
    notes: { v1: { Notes: ServiceClientConstructor } };
  };
  client = new notes.v1.Notes('127.0.0.1:50051', credentials.createInsecure());
});

afterAll(async () => {
  client.close();
  await app.close();
});

it('reads a note', async () => {
  const metadata = new Metadata();
  metadata.set('x-correlation-id', 'test-1');

  const note = await new Promise((resolve, reject) => {
    client['Get']!({ id: '1' }, metadata, (error: ServiceError | null, response: unknown) => (error ? reject(error) : resolve(response)));
  });

  expect(note).toMatchObject({ id: '1' });
});
```

### Authentication, limits, metrics and traces

Each one works when the application imports its module. **Without `/auth` or a guard of your own, anyone who reaches the port can call every method.**

| Module | What it does with a call |
|---|---|
| [`/auth`](#in-grpc-methods) | Asks for the bearer token of the metadata, and checks the permissions |
| [`/rate-limit`](#in-grpc-calls) | Counts it together with the HTTP requests of the client |
| [`/metrics`](#what-it-records) | Records its duration, by method and code |
| [`/tracing`](#grpc-calls) | Puts its commands and queries under the span of the public instrumentation |

### Not covered

There is no gRPC client module.

## Requirements

- NestJS 12.7 or later
- `@jsisques/ddd-kit` 0.10.0 or later, within 0.10.x
- Node.js `^20.19.0 || ^22.13.0 || >=24`
- An ESM project
- For `/mikro-orm`: MikroORM 7.2.6 or later, PostgreSQL and Node.js `>=22.17`. `runMigrations` also needs `@mikro-orm/migrations`, in the same version as `@mikro-orm/core`
- For `/typeorm`: TypeORM 1.0 or later, within 1.x, its `pg` driver and PostgreSQL. TypeORM 1.1.4 asks for Node.js 24.11 or later within 24.x
- For the `redis` backends of `/messaging` and `/jobs`: `bullmq` 6.9.0 or later within 6.x, `ioredis` 6.2.0 or later within 6.x, and Redis 6.2 or later with `maxmemory-policy noeviction`
- For the `postgres` backend of `/jobs`: `bullmq` 6.9.0 or later within 6.x, `pg` 8.23.1 or later within 8.x, and PostgreSQL 13 or later
- For `/rate-limit` with `redis`: `ioredis` 6.2.0 or later within 6.x, and Redis
- For `/mcp`: `@modelcontextprotocol/sdk` 1.32.3 or later, within 1.x
- For `/graphql`: `@nestjs/graphql` and `@nestjs/apollo` 14.3 or later, `@apollo/server` 5.5.5 or later, `graphql` 16.11 or later, within 16.x, `graphql-query-complexity` 2.x and, depending on the adapter, `@as-integrations/express5` or `@as-integrations/fastify`
- For `/metrics`: `@opentelemetry/api` 1.10, `@opentelemetry/sdk-metrics` 3.2, `@opentelemetry/exporter-prometheus` 0.303 and Node.js `>=22.15`
- For `/tracing`: `@opentelemetry/api` 1.10. The SDK that the application starts has its own requirements: 0.303 asks for Node.js `>=22.15`
- For `/trpc`: `@trpc/server` 11.37.2 or later, within 11.x
- For `/grpc`: `@nestjs/microservices` 12.7 or later within 12.x, `@grpc/grpc-js` 1.14.7 or later within 1.x, `@grpc/proto-loader` 0.8.1 or later within 0.8.x, `grpc-health-check` 2.x with `HealthModule` and `@grpc/reflection` 1.x with `reflection`

## Documentation

- [Roadmap](ROADMAP.md): what is planned and what waits for a decision
- [Decisions](docs/decisions/README.md): why the kit is built this way
- [Local setup](docs/operations/local-setup.md) and [release and publish](docs/operations/release-and-publish.md)

## License

[MIT](LICENSE)
