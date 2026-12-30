# Jobs on PostgreSQL, or on a backend of the application

`JobsModule` gets `backend: { type: 'postgres', url }` and `backend: new MyBackend()`. Issue #108, after #102 (`jobs.md`).
Branch `feat/jobs-postgres`, one pull request. Checks: test-first with `pnpm vitest run src/jobs`, then `pnpm check` (Docker is needed).

## Specs

Quoted from issue #108.

- S1: "The same handlers and callers run with `redis` and `postgres`, with no change"
- S2: "The acceptance criteria of #102 hold with PostgreSQL up, down and connected without answering. One suite of tests runs against both backends" (they are S1-S20 of `jobs.md`)
- S3: "An application with `postgres` does not need `ioredis`, and one with `redis` does not need `pg`"
- S4: "No error or log shows the URL of the database"
- S5: "An application passes its own `IJobsBackend`, and a test does it with one in memory"
- S6: "The README says how to run the migrations, how two applications share a database, when to choose each backend, and how to write one"
- S7: "The ADR-0025 has what the interface changed, or a new one replaces it"
- S8: "**It ignores `prefix`.** All the queues of a schema share one namespace, so the backend has to give `prefix` a meaning, such as the schema. Publishing to the prefix of another application depends on it."
- S9: "to fail at once without a connection and after 2 seconds without an answer, to start when the connection is ready, to close with a database that does not answer, and to store the dates of the schedules"
- S10: "What each method guarantees, above all: one replica runs each job, a scheduled run does not overlap, `InvalidJobDataException` is not tried again, and `publish` does not hang."
- S11: "What happens when a technology cannot do something, such as schedules. My proposal is that the application does not start, instead of ignoring it."
- S12: "The migrations do not run on their own: the application calls `runMigrations` of BullMQ in its deployment."
- Out of scope: a job in the transaction of a command, and `/messaging`.

## Design

### Options (`src/jobs/options.ts`)

- `PostgresJobsBackendOptions`: `type: 'postgres'`, and only `url`, `host`, `port`, `user`, `password`, `database`, `ssl` (`boolean | tls.ConnectionOptions`) and `max` (connections of each pool), all optional. No `pg.Pool` of the application: its `search_path` cannot be set, and BullMQ then uses the schema `bullmq`. A pool or client gets an error like that of Redis.
- `backend` is `RedisJobsBackendOptions | PostgresJobsBackendOptions | IJobsBackend`. An own backend is told apart by `typeof scheduleDates === 'function'` (an ioredis client has `publish`).
- `prefix` is the schema. With `postgres` it has to match `^[A-Za-z_][A-Za-z0-9_$]*$`, 63 characters at most; otherwise the start fails and says so.
- `url` has to be `postgres://` or `postgresql://`; the error does not show it. A `url` with an `options` parameter is refused: `pg` would let it win over the one that BullMQ uses to set `search_path`.

### Interface (`src/jobs/backend.ts`, exported in T2)

- `assertJob(job)` replaces `isValidSchedule`: it throws, with the reason, what the backend cannot run. `JobRunner` adds the name of the handler and stops the start. The present messages do not change.
- `start(jobs, settings)`, with `{ prefix, retry, keep, shutdownTimeoutMs, logger }`: a backend created by the application has no other way to get them.
- `scheduleDates({ prefix, queue })`, for the same reason.
- The rest does not change. The backends of the kit take only their own options and the logger in the constructor.

### What both backends share (`src/jobs/bullmq-workers.ts`)

The part of `RedisJobsBackend` about running: the retry of the start, `schedule`, `work`, `run`, `stop`. Each backend gives what differs: how to connect for a job, how to create the `Queue` and the `Worker`, how to store the dates, whether it is worth waiting for it in the shutdown, and how to cut the connections. `redis.ts` stays the only file that imports ioredis, and nothing that `postgres` loads imports it. `withoutCommand` moves to a file of its own.

### PostgreSQL (`src/jobs/postgres.ts` and `postgres-backend.ts`)

What was read in BullMQ 6.9.0 and pg 8.23.1:

- `new PostgresConnection({ ...pgConfig, schema })` makes a lazy `pg.Pool`; everything else goes to `pg`, also to its LISTEN client. `new PostgresQueueBackend(connection, name, opts, ownsConnection, listenName)` can share a connection: with `false`, `close()` does nothing. A worker has to own its connection, because only the owner recovers its LISTEN client. The factory is the third argument of `Queue` and the fourth of `Worker`, and the scheduler reuses the backend.
- `waitUntilReady` remembers a rejection for ever, and every query waits for it. So a connection that fails to be ready is thrown away and created again.
- **BullMQ only takes `ECONNREFUSED` as a lost connection** (`isNotConnectionError`). With any other cut, a job that finished well goes to `handleFailed`, the next run of a schedule is never stored, and the loop that asks for jobs does not wait. All those queries go through `connection.pool.query`, so `postgres.ts` wraps it and gives those errors `code: 'ECONNREFUSED'`: SQLSTATE `08*`, `53*`, `57P*`, codes of Node.js (`E` + letters), and the errors of `pg` without a code about a connection or a timeout. BullMQ then tries again until it works, as with Redis. `runRetryDelay` is 1 second.
- After `connection.close()` starts, a query never settles, and so `worker.close()` may not either, with its lock timer alive. To cut, the connection is not closed: its sockets are destroyed and new ones refused, so the queries reject and BullMQ closes by itself. `pg` takes `stream: () => Socket`, which is how they are tracked and refused (by throwing).
- The dates are fields of the `meta` table of BullMQ, for each queue: `kit:since` (only when there is none) and `kit:finished`. A subclass of `PostgresQueueBackend` stores `kit:finished` in `moveToCompleted`, before `super`, so an outage tries both again and the completion never comes without its date.

Behaviour:

- Publishing and health: one connection for each schema, `query_timeout` and `connectionTimeoutMillis` of 2 seconds, and a limit of 2 seconds for the whole operation. The one of the own prefix opens with the backend, so a missing `pg` stops the start. `check` also fails when the schema has no migrations.
- Workers: one connection for each job, with 10 seconds for both timeouts: more than any query of BullMQ needs, and a silent database is noticed before the lock of 30 seconds ends. Its LISTEN client is one connection for each job for as long as the application runs.
- Logs: `PostgreSQL error`, `warn`, once per outage, and once for the same message while nothing has worked in between. Errors lose everything but their message (`detail` can have data of a job).
- `close()` sends the end of the session and cuts.

### Tests

`jobs.module.spec.ts` becomes a suite without a technology (a `*.fixture.ts`, which the build leaves out) that `redis.spec.ts` and `postgres.spec.ts` run, each with a fixture of its technology: container, options through the proxy, `openQueue`, a replica that died with a job, and the dates. What belongs to one technology (options that it refuses) goes to its spec.

## Tasks

- [x] T1 (S1-S4, S8, S9, S12) The shared part, the `postgres` backend, its options, the suite for both, `pg` as an optional peer. Worker, then inline. Commit c55a88c. Risk: item 4 (shutdown and outages while jobs run).
- [x] T2 (S5, S10, S11) Export the interface with its guarantees, and a test with one in memory. Inline. Commit c55a88c, with T1: they change the same files.
- [x] T3 (S6, S7) README, ADR-0025, feature document, errors, threat model, C4, local setup, roadmap. Inline. The commit after T1.

## Log

- L1 (user, verbatim): "tenemos que hacer esta issue https://github.com/JSisques/nestjs-kit/issues/108"
- L2 (decision): BullMQ and not pg-boss. Its limits are in "PostgreSQL" above and have an answer in the public API of BullMQ and pg, without another library.
- L3 (T1): red first, with the suite green on Redis before the change. Changed from the Design: a refused socket fails on `connect` and does not throw, because `pg` also opens connections from callbacks; a pool client has an `error` listener, or a cut during the first check of BullMQ ended the process. The `publish` helper of the suite waits up to 4 seconds and not 1, for the whole run in parallel.
- L4 (T1): publishing to another prefix needed the schema of the own one, which Redis does not ask for. Fixed with a test, and each schema has its own report of errors.
- L5 (evidence): `pnpm check` passes with 1753 tests. With hooks that hide the library, the built module runs with `redis` without `pg` and with `postgres` without `ioredis`. The migrations of the README, twice, and the permissions to publish to another schema were run on PostgreSQL 13.
- L6 (independent verifier, no blockers): with two replicas, a restart, a kill of 4 seconds and a pause of 14 lost, repeated and overlapped no job. Fixed, each with a test that failed before: publishing after the shutdown opened a connection to another schema, and a server that takes no writes made the workers ask without a pause. Documented: `\u0000`. Not verified: TLS, PgBouncer and a real failover.
- L7 (user, verbatim): "arregla los 5 avisos". They are the advisory findings of the native review. R4-001: a schema without migrations was tried every 500 ms for ever; now only when it is needed. R3-002 and R4-002: a worker that failed to be ready left its job without starting for ever; reproduced and fixed. R3-001: a lost server already closed at once; now a test says so. R3-003: each spec file runs without the library of the other backend.
- L8 (independent verifier of L7, no blockers; CI): the lowest peers failed once with an uncaught `57P01`. It was of the module and not of the test: BullMQ leaves its LISTEN client without an error listener just after it connects and while it closes. Reproduced in both moments and fixed. Also, a worker that failed closes its connection before the next one opens. With a silent server, which nothing can tell from a slow one, the shutdown still waits for `shutdownTimeoutMs`.
- L9 (independent verifier of L8): a connection that ended along with the answer to `LISTEN` left its job without running for up to an hour, also before L8. Reproduced with a test and fixed: the errors of that client are given a moment later, which also replaces the fix of L8 for the one that opens.
- L10 (independent verifier of L9): after an outage a worker could wait for up to an hour with a job in its queue, or without the next run of its schedule, when nothing new was published. Seen in 3 of 4 storms with few connections in the server, and reproduced with a test. The wait is now of 10 seconds, the one that BullMQ has with Redis. It may be the storm that never ended.
- L11 (user, verbatim): "Esto no lo ibamos a quitar de bullmq? Es decir der la ruta src/jobs/bullmq/postgres-backend.ts para tenerla como src/jobs/postgres-backend.ts no lo decidimos en la issue anterior?", and then "Muve jobs en esta y crea la issue para lo de messaging". The files of `src/jobs/bullmq/` go up to `src/jobs/`, and `workers.ts` is `bullmq-workers.ts`. `/messaging` is #112.
- L12 (independent verifier of L10 and the move): both confirmed, the first one with cuts at the exact moments, also for a schedule, which is now a test. Its storms with few connections failed for another reason, also without a storm: 24 jobs with the default `max` need about 75 connections. With `max: 1` all passed. Documented in the README.
