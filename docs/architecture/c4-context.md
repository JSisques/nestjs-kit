---
title: System context (C4 level 1)
owner: JSisques
sources:
  - package.json
  - src/*/index.ts
  - src/cqrs/imports.spec.ts
verified: c55a88c
status: current
---

# System context

`@jsisques/nestjs-kit` is a library. It has no process, database or deployment of its own (`/mikro-orm` and `/typeorm` use the database of the application): it runs inside each NestJS application that installs it. It connects the contracts of `@jsisques/ddd-kit` to NestJS ([ADR-0001](../decisions/0001-the-kit-connects-ddd-kit-to-nestjs.md)).

```mermaid
flowchart LR
    client(["Client of the application"])
    orchestrator(["Orchestrator"])
    subgraph process["Process of the application"]
        app["NestJS application"]
        kit["<b>nestjs-kit</b><br/>NestJS modules"]
        ddd["ddd-kit<br/>Contracts and framework-free logic"]
        nest["NestJS 12<br/>on Express or Fastify"]
        pino["pino<br/>(optional)"]
        mikro["MikroORM 7<br/>(optional)"]
        typeorm["TypeORM 1<br/>(optional)"]
        mcpsdk["MCP SDK<br/>(optional)"]
        otel["OpenTelemetry<br/>(optional)"]
        bull["BullMQ and ioredis<br/>(optional)"]
        apollo["NestJS GraphQL and Apollo<br/>(optional)"]
        trpcserver["tRPC server<br/>(optional)"]
        grpclib["NestJS microservices and grpc-js<br/>(optional)"]
    end
    db[("PostgreSQL")]
    redis[("Redis")]
    npm["npm registry"]
    client -->|"Sends HTTP requests to"| app
    ai(["MCP client"]) -->|"Calls the tools of"| app
    gql(["GraphQL client"]) -->|"Queries"| app
    trpcclient(["tRPC client"]) -->|"Calls the procedures of"| app
    grpcclient(["gRPC client"]) -->|"Calls the methods of"| app
    prometheus(["Prometheus"]) -->|"Reads the metrics of"| app
    app -->|"Sends metrics and traces to"| collector(["Collector or other destinations<br/>(optional)"])
    orchestrator -->|"Probes liveness and readiness of"| app
    app -->|"Imports the modules of"| kit
    kit -->|"Implements and wires the ports of"| ddd
    kit -->|"Extends"| nest
    kit -->|"Writes logs with"| pino
    kit -->|"Stores data with"| mikro
    kit -->|"Stores data with"| typeorm
    kit -->|"Answers MCP messages with"| mcpsdk
    kit -->|"Records metrics and traces with"| otel
    kit -->|"Sends and takes events with"| bull
    kit -->|"Shares the counts of the rate limit with"| redis
    bull -->|"Reads and writes"| redis
    kit -->|"Serves GraphQL with"| apollo
    kit -->|"Serves tRPC with"| trpcserver
    kit -->|"Serves gRPC with"| grpclib
    mikro -->|"Reads and writes"| db
    typeorm -->|"Reads and writes"| db
    npm -->|"Delivers the package to"| app
```

| Actor or system | Role | Integration |
|---|---|---|
| Application | Imports one subpath per module, configures it and provides handlers, indicators and schemas | ESM imports, dependency injection |
| `@jsisques/ddd-kit` | Owns the ports, the buses, the execution context and the Problem Details format | Required peer |
| `@nestjs/common`, `@nestjs/core` | The framework | Required peers |
| `pino` | Writes the entries of `/logging` | Optional peer |
| `@mikro-orm/core`, `@mikro-orm/postgresql` | Run the persistence of `/mikro-orm`; the application configures them, with `@mikro-orm/nestjs` | Optional peers |
| `typeorm` | Runs the persistence of `/typeorm`; the application configures it, with `@nestjs/typeorm` | Optional peer |
| `@modelcontextprotocol/sdk` | Implements the MCP protocol for `/mcp` | Optional peer |
| `@opentelemetry/api`, `@opentelemetry/sdk-metrics`, `@opentelemetry/exporter-prometheus` | Record and serialize the metrics of `/metrics`; `@opentelemetry/api` also records the traces of `/tracing` | Optional peers |
| `bullmq`, `ioredis` | Run the queues of `/messaging` and `/jobs`; `ioredis` also shares the counts of `/rate-limit` | Optional peers |
| `pg` | Connects the `postgres` backend of `/jobs` | Optional peer |
| PostgreSQL of `/jobs` | With the `postgres` backend, holds one queue for each job and the dates of the schedules, in a schema for each application; the application runs the migrations of BullMQ | Through the connection options of `/jobs` |
| Redis | Holds one queue for each subscriber and for each job, the last good run of the watched schedules, and the counts of the rate limit | Through the connection options of `/messaging`, `/jobs` and `/rate-limit` |
| `@nestjs/graphql`, `@nestjs/apollo`, `@apollo/server`, `graphql`, `graphql-query-complexity` | Serve GraphQL and count the complexity for `/graphql`; the application adds the Apollo integration of its adapter | Optional peers |
| `@trpc/server` | Runs the routers of `/trpc` | Optional peer |
| `@nestjs/microservices`, `@grpc/grpc-js`, `@grpc/proto-loader` | Run the gRPC server of `/grpc` | Optional peers |
| `grpc-health-check`, `@grpc/reflection` | Define the health service and serve reflection for `/grpc` | Optional peers |
| Prometheus | Reads `/metrics` with its bearer token | HTTP |
| Other metric destinations | Receive the metrics, such as an OpenTelemetry collector | The `readers` that the application passes to `/metrics` |
| Trace destinations | Receive the traces, such as an OpenTelemetry collector or Jaeger | The SDK of OpenTelemetry, which the application starts |
| PostgreSQL | Stores the data, the outbox, the inbox, the event store and the dead letters | Through the MikroORM or TypeORM of the application |
| npm registry | Distributes the package; see [release and publish](../operations/release-and-publish.md) | Trusted publishing (OIDC) |

The version ranges are in `package.json:peerDependencies`. The application and the kit must share a single copy of ddd-kit, because two copies break `instanceof` and the context store ([ADR-0003](../decisions/0003-one-package-with-a-subpath-per-module.md)).

## Inside the package

There are no deployables to draw as C4 containers, so this is the next level down: each module is a subpath and a folder of `src/`.

```mermaid
flowchart TB
    context["/context"]
    logging["/logging"]
    cqrs["/cqrs"]
    clock["/clock"]
    http["/http"]
    health["/health"]
    mikroorm["/mikro-orm"]
    typeormModule["/typeorm"]
    mcp["/mcp"]
    graphql["/graphql"]
    metrics["/metrics"]
    messaging["/messaging"]
    jobs["/jobs"]
    auth["/auth"]
    ratelimit["/rate-limit"]
    tracing["/tracing"]
    trpc["/trpc"]
    grpc["/grpc"]
    token["LOGGER token<br/>src/logging/logger.token.ts"]
    shared["src/shared<br/>(internal)"]
    logging --> token
    mikroorm --> shared
    typeormModule --> shared
    cqrs --> token
    http --> token
    health --> token
    mcp --> token
    mcp -->|"Bus tokens"| cqrs
    mcp -->|"Statuses"| http
    graphql --> token
    graphql -->|"Statuses"| http
    graphql --> shared
    metrics --> token
    metrics -->|"METRICS token"| cqrs
    metrics --> shared
    cqrs --> shared
    http --> shared
    health --> shared
    mcp --> shared
    messaging --> token
    messaging --> shared
    jobs --> token
    jobs --> shared
    jobs -->|"Indicators"| health
    mcp -->|"Principal"| context
    auth -->|"Principal"| context
    auth --> shared
    ratelimit --> token
    ratelimit --> shared
    logging --> shared
    tracing --> shared
    trpc -->|"Guard"| auth
    trpc -->|"Principal and request"| context
    trpc -->|"Statuses"| http
    trpc --> token
    trpc --> shared
    grpc -->|"Request"| context
    grpc -->|"Readiness"| health
    grpc -->|"Statuses"| http
    grpc --> token
    grpc --> shared
```

The arrows are the only imports between folders. `/context`, `/clock`, `/mikro-orm` and `/typeorm` import no other module: they meet the rest through ddd-kit and injection tokens. `/messaging` takes its port tokens from `src/shared`, which `/mikro-orm` and `/typeorm` also export, so it imports neither. `/health` and `/metrics` skip their routes through `src/shared`, so they do not import `/rate-limit`. `/grpc` reaches `/rate-limit` and `/metrics` through the tokens of `src/shared/grpc-calls.ts`. `/cqrs`, `/logging`, `/messaging` and the outbox trace through `src/shared/tracing.ts`, which does nothing until `/tracing` installs itself there.

`src/cqrs/imports.spec.ts` proves that `/cqrs`, `/http`, `/health`, `/mikro-orm`, `/mcp`, `/graphql`, `/metrics`, `/messaging`, `/jobs`, `/auth`, `/rate-limit`, `/tracing`, `/trpc`, `/grpc` and `/typeorm` do not load pino, which is optional, that only `/mikro-orm` loads MikroORM, and that only `/typeorm` loads TypeORM, and that only `/metrics` and `/tracing` load OpenTelemetry. It also proves the following for every subpath but `/typeorm`, which loads none of them but is not checked: that only `/mcp` loads the MCP SDK, that only `/graphql` loads GraphQL and Apollo, that only `/trpc` loads tRPC, that only `/grpc` loads gRPC and `@nestjs/microservices`, that only `/messaging` and `/jobs` load BullMQ, both only once `redis` is chosen (their own `imports.spec.ts`), and that only they and `/rate-limit` load ioredis. `/clock` loads only ddd-kit and `@nestjs/common`. The root entry point, `src/index.ts`, exports nothing.
